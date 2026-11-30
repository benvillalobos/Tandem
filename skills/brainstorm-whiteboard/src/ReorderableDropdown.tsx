import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";

type Item = { id: string; name: string };
type Drag = {
  id: string; order: string[]; handle: HTMLButtonElement; pointerId: number;
  startX: number; startY: number; x: number; y: number; active: boolean; gap: number | null;
};
type Props = {
  label: string;
  items: Item[];
  value: string;
  disabled: boolean;
  onSelect: (id: string) => void;
  onReorder: (expectedOrder: string[], order: string[]) => Promise<void>;
};

export function ReorderableDropdown({ label, items, value, disabled, onSelect, onReorder }: Props) {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [dragging, setDragging] = useState(false);
  const [insertion, setInsertion] = useState<{ index: number; y: number } | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const drag = useRef<Drag | null>(null);
  const frame = useRef(0);
  const busy = useRef(false);
  const popupId = useId();
  const hintId = useId();
  const selected = items.find(item => item.id === value);
  useEffect(() => {
    if (!dragging) return;
    document.documentElement.classList.add("whiteboard-reordering");
    return () => document.documentElement.classList.remove("whiteboard-reordering");
  }, [dragging]);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);
  useLayoutEffect(() => {
    if (!open) return;
    const position = () => {
      const popup = root.current?.querySelector<HTMLElement>(".reorder-popup");
      if (!popup) return;
      popup.style.left = "0px";
      const bounds = popup.getBoundingClientRect();
      popup.style.left = `${Math.max(14 - bounds.left, Math.min(0, innerWidth - 14 - bounds.right))}px`;
    };
    position();
    window.addEventListener("resize", position);
    return () => window.removeEventListener("resize", position);
  }, [open]);
  function close(restoreFocus: boolean) {
    stopDrag();
    if (restoreFocus) trigger.current?.focus();
    setOpen(false);
  }
  function stopDrag() {
    cancelAnimationFrame(frame.current);
    const source = drag.current;
    drag.current = null;
    setDragging(false);
    setInsertion(null);
    if (source?.handle.hasPointerCapture(source.pointerId)) source.handle.releasePointerCapture(source.pointerId);
    return source;
  }
  function updateInsertion(source: Drag) {
    const scroller = list.current;
    if (!scroller) return;
    const bounds = scroller.getBoundingClientRect();
    const rows = [...scroller.querySelectorAll<HTMLElement>(".reorder-row")];
    if (!rows.length || source.x < bounds.left || source.x > bounds.right || source.y < bounds.top - 32 || source.y > bounds.bottom + 32) {
      source.gap = null;
      setInsertion(current => current === null ? current : null);
      return;
    }
    const rectangles = rows.map(row => row.getBoundingClientRect());
    const next = rectangles.findIndex(row => source.y < row.top + row.height / 2);
    const gap = next < 0 ? rows.length : next;
    source.gap = gap;
    const from = source.order.indexOf(source.id);
    if (gap === from || gap === from + 1) {
      setInsertion(current => current === null ? current : null);
      return;
    }
    const boundary = gap === rows.length ? rectangles.at(-1)!.bottom : rectangles[gap].top;
    const y = boundary - bounds.top + scroller.scrollTop;
    setInsertion(current => current?.index === gap && current.y === y ? current : { index: gap, y });
  }
  function trackDrag(previousTime: number) {
    frame.current = requestAnimationFrame(time => {
      const source = drag.current;
      const scroller = list.current;
      if (!source?.active || !scroller) return;
      const bounds = scroller.getBoundingClientRect();
      if (source.x >= bounds.left && source.x <= bounds.right && source.y >= bounds.top - 32 && source.y <= bounds.bottom + 32) {
        const edge = 32;
        const speed = source.y < bounds.top + edge ? -Math.min(1, (bounds.top + edge - source.y) / edge) :
          source.y > bounds.bottom - edge ? Math.min(1, (source.y - bounds.bottom + edge) / edge) : 0;
        scroller.scrollTop += speed * 600 * Math.min(32, time - previousTime) / 1000;
      }
      updateInsertion(source);
      trackDrag(time);
    });
  }
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) {
        close(Boolean(root.current?.contains(document.activeElement)));
      }
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  function focusItem(id: string, handle = false) {
    const buttons = root.current?.querySelectorAll<HTMLButtonElement>(handle ? ".reorder-handle" : ".reorder-choice");
    const button = [...buttons ?? []].find(button => button.value === id);
    button?.focus();
    button?.scrollIntoView({ block: "nearest" });
  }
  async function move(id: string, to: number, expectedOrder = items.map(item => item.id)) {
    if (disabled || busy.current) return;
    const from = expectedOrder.indexOf(id);
    if (from < 0 || from === to || to < 0 || to >= expectedOrder.length) return;
    const order = [...expectedOrder];
    order.splice(from, 1);
    order.splice(to, 0, id);
    busy.current = true;
    setSaving(true);
    setInsertion(null);
    try {
      await onReorder(expectedOrder, order);
      setNotice(`Moved ${items.find(item => item.id === id)?.name ?? label} to position ${to + 1}.`);
    } catch (failure) {
      setNotice(`Order not saved. ${String(failure)}`);
    } finally {
      busy.current = false;
      setSaving(false);
      requestAnimationFrame(() => {
        if (root.current?.querySelector(".reorder-popup:not([hidden])") && root.current.contains(document.activeElement)) focusItem(id, true);
      });
    }
  }
  return <div className="reorder-dropdown" ref={root} data-dragging={dragging}
    onBlur={event => {
      if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) close(false);
    }}
    onKeyDown={event => {
      if (event.key === "Escape" && open) {
        event.preventDefault(); event.stopPropagation(); close(true);
      }
    }}
  >
    <button className="secondary reorder-trigger" type="button" ref={trigger}
      role="combobox" aria-label={label} aria-haspopup="dialog" aria-controls={popupId}
      aria-expanded={open} disabled={disabled} title={selected?.name} data-value={value}
      onClick={() => { setOpen(!open); setNotice(""); }}
      onKeyDown={event => {
        if (["ArrowDown", "ArrowUp"].includes(event.key)) {
          event.preventDefault();
          setOpen(true);
          requestAnimationFrame(() => focusItem(value || items[0]?.id));
        }
      }}
    >
      <span>{selected?.name ?? "Connecting..."}</span><svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none"><path d="m3 4 3 3 3-3" stroke="currentColor" strokeWidth="1.5" /></svg>
    </button>
    <div id={popupId} role="dialog" aria-label={`${label} choices`} hidden={!open}
      className="reorder-popup" aria-busy={saving}>
      <p id={hintId} className="reorder-hint">Drag the grip to reorder. Or focus it and press Alt+Up/Down.</p>
      <div className="reorder-items" ref={list}>
        {items.map((item, index) => <div key={item.id} className="reorder-row"
          data-item-id={item.id} data-selected={item.id === value}
        >
          <button type="button" className="secondary reorder-handle" value={item.id}
            aria-label={`Reorder ${item.name}`}
            aria-describedby={hintId} aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
            aria-disabled={disabled || saving} title="Drag to reorder. Alt+Up/Down moves this item."
            onPointerDown={event => {
              if (disabled || busy.current || event.button !== 0 || !event.isPrimary) return;
              event.preventDefault();
              event.currentTarget.focus({ preventScroll: true });
              event.currentTarget.setPointerCapture(event.pointerId);
              drag.current = { id: item.id, order: items.map(item => item.id), handle: event.currentTarget,
                pointerId: event.pointerId, startX: event.clientX, startY: event.clientY,
                x: event.clientX, y: event.clientY, active: false, gap: null };
              setNotice("");
            }}
            onPointerMove={event => {
              const source = drag.current;
              if (!source || source.pointerId !== event.pointerId) return;
              source.x = event.clientX; source.y = event.clientY;
              if (!source.active && Math.hypot(source.x - source.startX, source.y - source.startY) >= 4) {
                source.active = true;
                setDragging(true);
                trackDrag(performance.now());
              }
              if (source.active) updateInsertion(source);
            }}
            onPointerUp={event => {
              const source = drag.current;
              if (!source || source.pointerId !== event.pointerId) return;
              source.x = event.clientX; source.y = event.clientY;
              if (source.active) updateInsertion(source);
              stopDrag();
              if (source.active && source.gap !== null) {
                const from = source.order.indexOf(source.id);
                void move(source.id, source.gap - (source.gap > from ? 1 : 0), source.order);
              }
            }}
            onPointerCancel={() => stopDrag()}
            onLostPointerCapture={() => { if (drag.current) stopDrag(); }}
            onDragStart={event => event.preventDefault()}
            onKeyDown={event => {
              if (event.altKey && ["ArrowUp", "ArrowDown"].includes(event.key)) {
                event.preventDefault(); event.stopPropagation();
                void move(item.id, index + (event.key === "ArrowUp" ? -1 : 1));
              }
            }}
          ><svg aria-hidden="true" width="10" height="16" viewBox="0 0 10 16" fill="currentColor"><circle cx="3" cy="3" r="1" /><circle cx="7" cy="3" r="1" /><circle cx="3" cy="8" r="1" /><circle cx="7" cy="8" r="1" /><circle cx="3" cy="13" r="1" /><circle cx="7" cy="13" r="1" /></svg></button>
          <button type="button" className="secondary reorder-choice" value={item.id}
            data-value={item.id} aria-pressed={item.id === value} disabled={disabled || saving}
            onClick={() => { close(true); onSelect(item.id); }}
            onKeyDown={event => {
              if (["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) {
                event.preventDefault();
                const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 :
                  (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
                focusItem(items[next].id);
              }
            }}
          >{item.name}</button>
        </div>)}
        {insertion && <div className="reorder-insertion" aria-hidden="true"
          data-index={insertion.index} style={{ top: insertion.y }} />}
      </div>
      <p className="reorder-notice" role="status">{saving ? "Saving order..." : notice}</p>
    </div>
  </div>;
}
