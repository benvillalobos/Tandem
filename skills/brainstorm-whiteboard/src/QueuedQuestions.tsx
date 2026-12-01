import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import { createPortal } from "react-dom";
import { CaptureUpdateAction, sceneCoordsToViewportCoords, viewportCoordsToSceneCoords } from "@excalidraw/excalidraw";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { parseQuestionQueue, questionPosition } from "../shared/queued-questions.mjs";
import type { QuestionAnchor, QueuedQuestionView } from "../shared/queued-questions.mjs";

type Props = {
  api: ExcalidrawImperativeAPI | null;
  container: RefObject<HTMLElement>;
  topic: { topicId: string; projectId: string; name: string; projectName: string } | null;
  instanceId: string;
  questions: QueuedQuestionView[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDraftChange: (dirty: boolean) => void;
  onNavigate: (question: QueuedQuestionView) => boolean;
  onSaved: (queue: ReturnType<typeof parseQuestionQueue>) => void;
};
type Draft = { id: string; topicId: string; projectId: string; context: string; anchor: QuestionAnchor; text: string };

export function QueuedQuestions({ api, container, topic, instanceId, questions, open, onOpenChange, onDraftChange, onNavigate, onSaved }: Props) {
  const [menuTarget, setMenuTarget] = useState<HTMLElement | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const draftRef = useRef<Draft | null>(null);
  const [composing, setComposing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [view, setView] = useState(0);
  const layer = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const panel = useRef<HTMLElement>(null);
  const restoreFocus = useRef<HTMLElement | null>(null);
  const contextPoint = useRef<{ x: number; y: number } | null>(null);
  const navigateTo = useRef<string | null>(null);
  const current = useRef({ topic, onDraftChange });
  current.current = { topic, onDraftChange };
  const setCurrentDraft = (value: Draft | null) => {
    draftRef.current = value; setDraft(value); onDraftChange(value !== null);
  };
  const focusCanvas = () => container.current?.querySelector<HTMLElement>(".excalidraw")?.focus();
  function showComposer() {
    restoreFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setComposing(true);
  }
  function begin(anchor: QuestionAnchor) {
    const active = current.current.topic;
    if (!active || !api) return;
    api.updateScene({ appState: { contextMenu: null }, captureUpdate: CaptureUpdateAction.NEVER });
    if (!draftRef.current) {
      const value = { id: `question-${crypto.randomUUID()}`, projectId: active.projectId, topicId: active.topicId,
        context: `${active.projectName} / ${active.name}`, anchor, text: "" };
      draftRef.current = value; setDraft(value); current.current.onDraftChange(true);
      setError("");
    }
    showComposer();
  }
  const beginRef = useRef(begin);
  beginRef.current = begin;
  useEffect(() => {
    const root = container.current;
    if (!root || !api) return;
    const slot = document.createElement("li");
    slot.className = "queued-question-menu-slot";
    // Like the toolbar toggle, augment a native surface that has no public extension slot.
    const attach = () => {
      const menu = root.querySelector(".context-menu");
      if (menu) {
        if (slot.parentElement !== menu) menu.prepend(slot);
        setMenuTarget(value => value === slot ? value : slot);
      } else {
        slot.remove(); setMenuTarget(value => value === null ? value : null);
      }
    };
    const context = (event: MouseEvent) => {
      if (event.target instanceof HTMLCanvasElement) contextPoint.current = viewportCoordsToSceneCoords(event, api.getAppState());
    };
    const keyboard = (event: KeyboardEvent) => {
      if (event.target instanceof HTMLElement && event.target.closest("input, textarea, select, button, dialog, [contenteditable=true]")) return;
      if (event.key !== "ContextMenu" && !(event.key === "F10" && event.shiftKey)) return;
      event.preventDefault(); event.stopPropagation();
      const app = api.getAppState(), selected = api.getSceneElements().find(element => app.selectedElementIds[element.id]);
      const center = viewportCoordsToSceneCoords({ clientX: app.offsetLeft + app.width / 2, clientY: app.offsetTop + app.height / 2 }, app);
      const position = selected ? questionPosition({ elementId: selected.id, ...center }, [selected]) : center;
      beginRef.current({ elementId: selected?.id ?? null, x: position.x, y: position.y });
    };
    const observer = new MutationObserver(attach);
    observer.observe(root, { subtree: true, childList: true });
    root.addEventListener("contextmenu", context, true);
    root.addEventListener("keydown", keyboard, true);
    attach();
    return () => {
      observer.disconnect(); slot.remove();
      root.removeEventListener("contextmenu", context, true);
      root.removeEventListener("keydown", keyboard, true);
    };
  }, [api, container]);
  useEffect(() => {
    if (!api) return;
    return api.onChange(() => setView(value => value + 1));
  }, [api]);
  useLayoutEffect(() => {
    const menu = menuTarget?.parentElement, root = container.current;
    if (!menu || !root) return;
    const fit = () => {
      menu.style.maxHeight = `${Math.max(80, root.getBoundingClientRect().bottom - menu.getBoundingClientRect().top - 8)}px`;
      menu.style.overflowY = "auto";
    };
    const observer = new ResizeObserver(fit);
    observer.observe(root); observer.observe(menu); fit();
    return () => { observer.disconnect(); menu.style.removeProperty("max-height"); menu.style.removeProperty("overflow-y"); };
  }, [menuTarget, container]);
  useLayoutEffect(() => {
    if (composing && dialog.current && !dialog.current.open) {
      dialog.current.showModal(); textarea.current?.focus();
    } else if (!composing && dialog.current?.open) {
      dialog.current.close();
      if (restoreFocus.current?.isConnected && !restoreFocus.current.closest(".context-menu")) restoreFocus.current.focus();
      else focusCanvas();
    }
  }, [composing]);
  useEffect(() => {
    if (open) panel.current?.focus();
  }, [open]);
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || composing) return;
      if (open) {
        event.preventDefault(); event.stopPropagation(); onOpenChange(false);
        container.current?.querySelector<HTMLElement>(".queued-questions-toggle")?.focus();
      } else if (expanded) {
        event.preventDefault(); event.stopPropagation(); setExpanded(null);
        layer.current?.querySelector<HTMLButtonElement>(`[data-question-id="${CSS.escape(expanded)}"]`)?.focus();
      }
    };
    document.addEventListener("keydown", escape, true);
    return () => document.removeEventListener("keydown", escape, true);
  }, [open, composing, expanded, onOpenChange, container]);
  useEffect(() => {
    if (!api || !topic || !navigateTo.current) return;
    const question = questions.find(item => item.id === navigateTo.current && item.topicId === topic.topicId);
    if (!question) return;
    const position = questionPosition(question.anchor, api.getSceneElements()), app = api.getAppState();
    api.updateScene({ appState: {
      scrollX: Math.max(100, (app.width - 360) / 2) / app.zoom.value - position.x,
      scrollY: app.height / (2 * app.zoom.value) - position.y,
    }, captureUpdate: CaptureUpdateAction.NEVER });
    navigateTo.current = null;
    requestAnimationFrame(() => layer.current?.querySelector<HTMLButtonElement>(`[data-question-id="${CSS.escape(question.id)}"]`)?.focus());
  }, [api, topic, questions, view]);
  function askFromMenu() {
    if (!api) return;
    const app = api.getAppState(), point = contextPoint.current ?? viewportCoordsToSceneCoords({
      clientX: app.offsetLeft + app.width / 2, clientY: app.offsetTop + app.height / 2,
    }, app);
    const elementMenu = app.contextMenu?.items.some(item => item && typeof item === "object" && item.name === "copy");
    const selected = elementMenu ? api.getSceneElements().filter(element => app.selectedElementIds[element.id]) : [];
    const element = [...selected].reverse().find(item => {
      const dx = point.x - item.x - item.width / 2, dy = point.y - item.y - item.height / 2;
      const x = Math.cos(item.angle) * dx + Math.sin(item.angle) * dy;
      const y = -Math.sin(item.angle) * dx + Math.cos(item.angle) * dy;
      return Math.abs(x) <= item.width / 2 + 8 / app.zoom.value && Math.abs(y) <= item.height / 2 + 8 / app.zoom.value;
    }) ?? selected[0];
    const position = element ? questionPosition({ elementId: element.id, ...point }, [element]) : point;
    begin({ elementId: element?.id ?? null, x: position.x, y: position.y });
  }
  function dismissDraft() {
    if (saving || draft?.text.trim() && !window.confirm("Discard this unsaved question? Choose Cancel to keep writing.")) return;
    setCurrentDraft(null); setComposing(false); setError("");
  }
  async function save() {
    const submitted = draftRef.current;
    if (!submitted || !submitted.text.trim() || saving) return;
    setSaving(true); setError("");
    try {
      const { context, ...input } = submitted;
      const response = await fetch("/queued-questions", { method: "POST",
        headers: { "Content-Type": "application/json", "x-whiteboard-instance": instanceId }, body: JSON.stringify(input) });
      const result: unknown = await response.json();
      if (!response.ok) throw new Error(result && typeof result === "object" && "error" in result ? String(result.error) : `HTTP ${response.status}`);
      const queue = parseQuestionQueue(result);
      if (!queue.questions.some(item => item.id === submitted.id && item.text === submitted.text)) throw new Error("The save response did not confirm this question.");
      onSaved(queue);
      setExpanded(null); setCurrentDraft(null); setComposing(false);
    } catch (failure) { setError(`Question not confirmed saved. ${String(failure)} Your text is kept here; retry with the same question ID.`); }
    finally { setSaving(false); }
  }
  function revisit(question: QueuedQuestionView) {
    if (draftRef.current) { showComposer(); return; }
    if (!onNavigate(question)) return;
    navigateTo.current = question.id;
    setExpanded(question.id); setView(value => value + 1);
  }
  const bounds = layer.current?.getBoundingClientRect();
  const localQuestions = questions.filter(question => question.topicId === topic?.topicId && question.projectId === topic.projectId);
  const selected = localQuestions.find(question => question.id === expanded);
  return <>
    {menuTarget && createPortal(<button type="button" className="context-menu-item" aria-label="Ask a question" disabled={!topic}
      onClick={askFromMenu} onKeyDown={event => {
        if (event.key === "Escape") { event.stopPropagation(); api?.updateScene({ appState: { contextMenu: null }, captureUpdate: CaptureUpdateAction.NEVER }); focusCanvas(); }
      }}><span className="context-menu-item__label">Ask a question</span><kbd>Shift+F10</kbd></button>, menuTarget)}
    <div ref={layer} className="queued-question-layer">
      {api && bounds && localQuestions.map((question, index) => {
        const position = questionPosition(question.anchor, api.getSceneElements());
        const screen = sceneCoordsToViewportCoords({ sceneX: position.x, sceneY: position.y }, api.getAppState());
        const overlap = localQuestions.slice(0, index).filter(item =>
          item.anchor.elementId === question.anchor.elementId && (item.anchor.elementId !== null ||
            item.anchor.x === question.anchor.x && item.anchor.y === question.anchor.y)).length;
        return <button type="button" key={question.id} className="queued-question-marker" data-question-id={question.id}
          aria-label={`Open question: ${question.text}`} title={question.text} aria-expanded={expanded === question.id}
          style={{ left: screen.x - bounds.left + 12 + overlap * 30, top: screen.y - bounds.top - 12 }}
          onPointerDown={event => event.stopPropagation()} onDoubleClick={event => { event.stopPropagation(); setExpanded(question.id); }}
          onKeyDown={event => { event.stopPropagation(); if (event.key === "Enter" || event.key === " ") { event.preventDefault(); setExpanded(question.id); } }}
        >?</button>;
      })}
    </div>
    {selected && <aside className="queued-question-detail" aria-label="Queued question" onKeyDown={event => event.stopPropagation()}>
      <button type="button" className="question-close" aria-label="Collapse question" onClick={() => {
        setExpanded(null); layer.current?.querySelector<HTMLButtonElement>(`[data-question-id="${CSS.escape(selected.id)}"]`)?.focus();
      }}>x</button>
      <span className="question-eyebrow">Unanswered</span>
      <p className="question-context">{selected.projectName} / {selected.topicName}</p>
      <p className="question-text">{selected.text}</p>
      {questionPosition(selected.anchor, api?.getSceneElements() ?? []).missingElement &&
        <p className="question-hint">The linked element was removed. This question is kept at its original position.</p>}
    </aside>}
    {open && <aside ref={panel} tabIndex={-1} className="queued-questions-panel" aria-label="Questions" onKeyDown={event => event.stopPropagation()}>
      <div className="questions-heading"><h2>Questions <span>{questions.length}</span></h2>
        <button type="button" aria-label="Close questions" onClick={() => {
          onOpenChange(false); container.current?.querySelector<HTMLElement>(".queued-questions-toggle")?.focus();
        }}>x</button></div>
      <p className="question-hint">Your unanswered questions across projects. Nothing is sent to chat.</p>
      {draft && <button type="button" className="resume-question" onClick={showComposer}>Resume unsaved question</button>}
      <button type="button" disabled={!topic} onClick={() => {
        if (!api) return;
        const app = api.getAppState(), element = api.getSceneElements().find(item => app.selectedElementIds[item.id]);
        const center = viewportCoordsToSceneCoords({ clientX: app.offsetLeft + app.width / 2, clientY: app.offsetTop + app.height / 2 }, app);
        const position = element ? questionPosition({ elementId: element.id, ...center }, [element]) : center;
        begin({ elementId: element?.id ?? null, x: position.x, y: position.y });
      }}>Ask a question</button>
      {!questions.length && <p className="question-empty">Right-click a node or the canvas to collect questions as you learn. Or use Shift+F10 on the drawing.</p>}
      <ol className="queued-question-list">{questions.map(question => <li key={question.id}>
        <button type="button" onClick={() => revisit(question)}>
          <span className="question-context">{question.projectName} / {question.topicName}</span>
          <span className="question-text">{question.text}</span>
          <span className="question-hint">{question.position.missingElement ? "Linked element removed" : question.anchor.elementId ? "Linked to element" : "Canvas note"} / Revisit</span>
        </button>
      </li>)}</ol>
    </aside>}
    <dialog ref={dialog} className="question-composer" aria-labelledby="question-composer-title"
      onCancel={event => { event.preventDefault(); if (!saving) setComposing(false); }} onKeyDown={event => event.stopPropagation()}>
      <form onSubmit={event => { event.preventDefault(); void save(); }}>
        <h2 id="question-composer-title">Ask a question</h2>
        <p className="question-context">{draft?.context}</p>
        <label htmlFor="queued-question-text">Your question</label>
        <textarea id="queued-question-text" ref={textarea} value={draft?.text ?? ""} maxLength={10000} rows={5} disabled={saving}
          onChange={event => { if (draftRef.current) setCurrentDraft({ ...draftRef.current, text: event.target.value }); }}
          onKeyDown={event => { if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) { event.preventDefault(); void save(); } }} />
        <p className="question-hint">Saved separately from the drawing. No message or answer is generated.</p>
        {error && <p role="alert" className="question-save-error">{error}</p>}
        <div className="question-composer-actions">
          <button type="button" disabled={saving} onClick={dismissDraft}>Cancel</button>
          <button type="button" disabled={saving} onClick={() => setComposing(false)}>Keep draft</button>
          <button type="submit" disabled={saving || !draft?.text.trim()}>{saving ? "Saving..." : "Save question"}</button>
        </div>
      </form>
    </dialog>
  </>;
}
