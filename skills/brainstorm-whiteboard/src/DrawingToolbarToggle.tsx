import { useEffect, useState } from "react";
import type { RefObject } from "react";
import { createPortal } from "react-dom";

type Props = {
  container: RefObject<HTMLElement>;
  collapsed: boolean;
  onToggle: () => void;
};

export function DrawingToolbarToggle({ container, collapsed, onToggle }: Props) {
  const [target, setTarget] = useState<HTMLElement | null>(null);

  useEffect(() => {
    const root = container.current;
    if (!root) return;
    const slot = document.createElement("span");
    slot.className = "drawing-toolbar-toggle-slot";
    // Excalidraw has no toolbar slot and replaces its lock control at responsive breakpoints.
    const attach = () => {
      const lock = root.querySelector(".App-toolbar-container .ToolIcon__lock");
      if (lock) {
        if (slot.nextSibling !== lock) lock.before(slot);
        setTarget(current => current === slot ? current : slot);
      } else {
        slot.remove();
        setTarget(current => current === null ? current : null);
      }
    };
    const observer = new MutationObserver(attach);
    observer.observe(root, { childList: true, subtree: true });
    attach();
    return () => {
      observer.disconnect();
      slot.remove();
    };
  }, [container]);

  const label = collapsed ? "Expand drawing toolbar" : "Minimize drawing toolbar";
  return target && createPortal(
    <button
      type="button"
      className="ToolIcon_type_button drawing-toolbar-toggle"
      aria-label={label}
      title={label}
      aria-expanded={!collapsed}
      onClick={event => {
        event.currentTarget.focus();
        onToggle();
      }}
    >
      <span className="ToolIcon__icon">
        <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
          <path d="M5 12h14" />
          {collapsed && <path d="M12 5v14" />}
        </svg>
      </span>
    </button>,
    target,
  );
}
