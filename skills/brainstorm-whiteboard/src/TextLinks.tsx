import { useEffect, useRef, useState } from "react";
import { CaptureUpdateAction, FONT_FAMILY, normalizeLink, sceneCoordsToViewportCoords } from "@excalidraw/excalidraw";
import type { ExcalidrawElement, ExcalidrawTextElement } from "@excalidraw/excalidraw/element/types";
import type { AppState, ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

export class TextLinkProjection {
  private hidden = new Map<string, string>();

  restore(elements: readonly ExcalidrawElement[]): ExcalidrawElement[] {
    return elements.map(element => {
      const link = this.hidden.get(element.id);
      return element.type === "text" && !element.link && link ? { ...element, link } : element;
    });
  }

  project(elements: readonly ExcalidrawElement[], selected: AppState["selectedElementIds"]): ExcalidrawElement[] {
    this.hidden.clear();
    return elements.map(element => {
      // Selected text keeps its link for the native link editor, which draws no link icon.
      if (element.type !== "text" || !element.link || selected[element.id]) return element;
      this.hidden.set(element.id, element.link);
      return { ...element, link: null };
    });
  }

  update(api: ExcalidrawImperativeAPI, elements: readonly ExcalidrawElement[], app: AppState) {
    const restored = this.restore(elements);
    const projected = this.project(restored, app.selectedElementIds);
    if (projected.some((element, index) => element.link !== elements[index].link)) {
      api.updateScene({ elements: projected, captureUpdate: CaptureUpdateAction.NEVER });
    }
    return restored;
  }
}

export function TextLinks({ api, projection }: { api: ExcalidrawImperativeAPI | null; projection: TextLinkProjection }) {
  const layer = useRef<HTMLDivElement>(null);
  const [modifier, setModifier] = useState(false);
  const [view, setView] = useState<{ elements: ExcalidrawTextElement[]; app: AppState } | null>(null);
  useEffect(() => {
    if (!api) return;
    const update = () => {
      const app = api.getAppState();
      const elements = projection.restore(api.getSceneElements()).filter((element): element is ExcalidrawTextElement =>
        element.type === "text" && !element.isDeleted && Boolean(element.link) && element.id !== app.editingTextElement?.id);
      setView({ elements, app });
    };
    const key = (event: KeyboardEvent | PointerEvent) => setModifier(event.ctrlKey || event.metaKey);
    const blur = () => setModifier(false);
    update();
    const unsubscribe = api.onChange(update);
    document.addEventListener("keydown", key);
    document.addEventListener("keyup", key);
    document.addEventListener("pointermove", key);
    window.addEventListener("blur", blur);
    return () => {
      unsubscribe();
      document.removeEventListener("keydown", key);
      document.removeEventListener("keyup", key);
      document.removeEventListener("pointermove", key);
      window.removeEventListener("blur", blur);
    };
  }, [api, projection]);
  const bounds = layer.current?.getBoundingClientRect();
  return <div ref={layer} className="text-links" data-modifier={modifier}>
    {view && bounds && view.elements.map(element => {
      const { app } = view;
      const { x, y } = sceneCoordsToViewportCoords({ sceneX: element.x, sceneY: element.y }, app);
      const family = Object.entries(FONT_FAMILY).find(([, id]) => id === element.fontFamily)?.[0];
      return <a key={element.id} className="text-link" data-element-id={element.id}
        href={normalizeLink(element.link!)} target="_blank" rel="noopener noreferrer"
        title={`${element.link} (Ctrl+click to open)`} aria-keyshortcuts="Control+Enter Meta+Enter"
        style={{
          left: x - bounds.left, top: y - bounds.top, width: element.width * app.zoom.value,
          height: element.height * app.zoom.value, fontSize: element.fontSize * app.zoom.value,
          fontFamily: family, lineHeight: element.lineHeight,
          textAlign: element.textAlign === "center" || element.textAlign === "right" ? element.textAlign : "left",
          transform: `rotate(${element.angle}rad)`, opacity: element.opacity / 100,
          textDecorationColor: element.strokeColor,
        }}
        onPointerDown={event => {
          if (event.ctrlKey || event.metaKey) { event.preventDefault(); event.stopPropagation(); }
        }}
        onClick={event => {
          if (event.detail && !event.ctrlKey && !event.metaKey) event.preventDefault();
        }}
      >{element.text}</a>;
    })}
  </div>;
}
