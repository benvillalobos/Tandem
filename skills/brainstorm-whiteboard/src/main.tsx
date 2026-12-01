import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { CaptureUpdateAction, Excalidraw, MainMenu, exportToBlob, restoreElements } from "@excalidraw/excalidraw";
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { AppState, ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { canonicalScene, editorOperationsBetween, fingerprint, latestSealedEdit } from "../shared/scene.mjs";
import { focusQuestionElements, parseQuestionCatalog } from "../shared/questions.mjs";
import type { Question } from "../shared/questions.mjs";
import { DrawingToolbarToggle } from "./DrawingToolbarToggle.js";
import { ReorderableDropdown } from "./ReorderableDropdown.js";
import { TextLinkProjection, TextLinks } from "./TextLinks.js";
import { QueuedQuestions } from "./QueuedQuestions.js";
import { parseQuestionQueue } from "../shared/queued-questions.mjs";
import type { QueuedQuestionView } from "../shared/queued-questions.mjs";
import "@excalidraw/excalidraw/index.css";
import "./style.css";

type Scene = ReturnType<typeof canonicalScene>;
type Topic = { topicId: string; projectId: string; name: string };
type Project = { projectId: string; name: string; goal: string; defaultTopicId: string };
type State = { topicId: string; topicName: string; versionId: string; scene: Scene; latestSealedVersionId: string; hasUnsealedChanges: boolean; sealedCount: number };
type Result = State & { error?: string; sealed?: boolean };
type RenderResult = { topicId?: string; versionId?: string; dataURL?: string; width?: number; height?: number; error?: string };
declare global { interface Window { __whiteboardRender?: RenderResult } }
function parseState(value: unknown): State {
  if (!value || typeof value !== "object" || !("versionId" in value) || typeof value.versionId !== "string" ||
      !("topicId" in value) || typeof value.topicId !== "string" || !("topicName" in value) || typeof value.topicName !== "string" ||
      !("scene" in value) || !("latestSealedVersionId" in value) || typeof value.latestSealedVersionId !== "string" ||
      !("sealedCount" in value) || typeof value.sealedCount !== "number" || !("hasUnsealedChanges" in value)) throw new Error("Invalid working-state response.");
  return { topicId: value.topicId, topicName: value.topicName, versionId: value.versionId, scene: canonicalScene(value.scene), latestSealedVersionId: value.latestSealedVersionId,
    sealedCount: value.sealedCount, hasUnsealedChanges: Boolean(value.hasUnsealedChanges) };
}
function parseTopics(value: unknown): Topic[] {
  if (!value || typeof value !== "object" || !("topics" in value) || !Array.isArray(value.topics)) throw new Error("Invalid topic list.");
  return value.topics.map((topic: unknown) => {
    if (!topic || typeof topic !== "object" || !("topicId" in topic) || typeof topic.topicId !== "string" ||
        !("projectId" in topic) || typeof topic.projectId !== "string" ||
        !("name" in topic) || typeof topic.name !== "string") throw new Error("Invalid topic identity.");
    return { topicId: topic.topicId, projectId: topic.projectId, name: topic.name };
  });
}
function parseProjects(value: unknown): Project[] {
  if (!value || typeof value !== "object" || !("projects" in value) || !Array.isArray(value.projects)) throw new Error("Invalid project list.");
  return value.projects.map((project: unknown) => {
    if (!project || typeof project !== "object" ||
        !("projectId" in project) || typeof project.projectId !== "string" ||
        !("name" in project) || typeof project.name !== "string" ||
        !("goal" in project) || typeof project.goal !== "string" ||
        !("defaultTopicId" in project) || typeof project.defaultTopicId !== "string") throw new Error("Invalid project identity or goal.");
    return { projectId: project.projectId, name: project.name, goal: project.goal, defaultTopicId: project.defaultTopicId };
  });
}
const nativeElements = (scene: Scene) => {
  // Excalidraw restoration treats zero as a missing stroke width; zero is explicit in our API.
  const elements = scene.elements as readonly ExcalidrawElement[];
  const zeroStroke = new Set(elements.filter((element) => element.strokeWidth === 0).map((element) => element.id));
  return restoreElements(elements, null, { repairBindings: true })
    .filter((element) => !element.isDeleted)
    .map((element) => zeroStroke.has(element.id) ? { ...element, strokeWidth: 0 } : element);
};
const editorScene = (scene: Scene) => canonicalScene({ elements: nativeElements(scene) });

function Whiteboard() {
  const [api, setApi] = useState<ExcalidrawImperativeAPI | null>(null);
  const [drawingToolsCollapsed, setDrawingToolsCollapsed] = useState(false);
  const apiRef = useRef<ExcalidrawImperativeAPI | null>(null);
  const boardRef = useRef<HTMLElement | null>(null);
  const [textLinks] = useState(() => new TextLinkProjection());
  const moreRef = useRef<HTMLDetailsElement | null>(null);
  const sealRef = useRef<HTMLButtonElement | null>(null);
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const controlsRef = useRef<HTMLDivElement | null>(null);
  const actionsRef = useRef<HTMLDivElement | null>(null);
  const sealSlotRef = useRef<HTMLSpanElement | null>(null);
  const [sealOverflow, setSealOverflow] = useState(true);
  const [state, setState] = useState<State | null>(null);
  const [topics, setTopics] = useState<Topic[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectId, setProjectId] = useState("");
  const projectTopics = useRef(new Map<string, string>());
  const [memoryOnly, setMemoryOnly] = useState(true);
  const [questions, setQuestions] = useState<ReturnType<typeof parseQuestionCatalog>>(new Map());
  const [questionId, setQuestionId] = useState("");
  const [answerOpen, setAnswerOpen] = useState(false);
  const [queuedQuestions, setQueuedQuestions] = useState<QueuedQuestionView[]>([]);
  const [queuedQuestionsOpen, setQueuedQuestionsOpen] = useState(false);
  const [questionDraft, setQuestionDraft] = useState(false);
  const questionDraftRef = useRef(false);
  const questionFocus = useRef<Question | null>(null);
  const topicId = useRef("");
  const [creating, setCreating] = useState(false);
  const [ordering, setOrdering] = useState(false);
  const orderingRef = useRef(false);
  const [interacting, setInteracting] = useState(false);
  const [message, setMessage] = useState("Connecting to the whiteboard...");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [resetting, setResetting] = useState(false);
  const base = useRef<State | null>(null), local = useRef<Scene | null>(null), latest = useRef<State | null>(null);
  // Compare user edits with the installed native projection, not its pre-restoration path origins.
  const displayedBase = useRef<Scene | null>(null);
  const instance = useRef(""), inFlight = useRef(false), installing = useRef(false), blocked = useRef(false);
  const stream = useRef<EventSource | null>(null);
  const resubscribe = useRef<() => void>(() => {});
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const captureApi = useCallback((value: ExcalidrawImperativeAPI) => { apiRef.current = value; setApi(value); }, []);
  const captureSeal = useCallback((button: HTMLButtonElement | null) => {
    if (!button && sealRef.current === document.activeElement) moreRef.current?.querySelector("summary")?.focus();
    sealRef.current = button;
  }, []);
  useLayoutEffect(() => {
    const toolbar = toolbarRef.current, controls = controlsRef.current, actions = actionsRef.current, slot = sealSlotRef.current;
    if (!toolbar || !controls || !actions || !slot || !moreRef.current) return;
    const measure = () => {
      const gap = (element: HTMLElement) => parseFloat(getComputedStyle(element).columnGap) || 0;
      const children = [...controls.children];
      const controlWidth = children.reduce((width, child) => width + child.getBoundingClientRect().width, 0) +
        Math.max(0, children.length - 1) * gap(controls);
      const actionWidth = slot.getBoundingClientRect().width + moreRef.current!.getBoundingClientRect().width +
        (actions.querySelector(".board-status")?.getBoundingClientRect().width ?? 0) + 2 * gap(actions);
      const overflow = controlWidth + actionWidth + gap(toolbar) > toolbar.clientWidth;
      if (actions.dataset.sealOverflow !== String(overflow) && sealRef.current === document.activeElement) {
        moreRef.current?.querySelector("summary")?.focus();
      }
      setSealOverflow(overflow);
    };
    const observer = new ResizeObserver(measure);
    for (const element of [toolbar, controls, slot, moreRef.current, ...controls.children]) observer.observe(element);
    measure();
    return () => observer.disconnect();
  }, []);
  function closeMore(restoreFocus = true) {
    const menu = moreRef.current;
    if (!menu?.open) return;
    if (restoreFocus) menu.querySelector("summary")?.focus();
    menu.open = false;
  }
  function moreAction(action: () => void) {
    closeMore();
    action();
  }
  useEffect(() => {
    const dismiss = (event: PointerEvent) => {
      const menu = moreRef.current;
      if (menu?.open && event.target instanceof Node && !menu.contains(event.target)) {
        closeMore(menu.contains(document.activeElement));
      }
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && moreRef.current?.open) {
        event.preventDefault(); event.stopPropagation(); closeMore();
      }
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("keydown", escape, true);
    };
  }, []);
  const install = useCallback((next: State) => {
    if (next.topicId !== topicId.current) return;
    const changingTopic = !base.current || base.current.topicId !== next.topicId;
    const elements = nativeElements(next.scene);
    if (questionFocus.current && !elements.some((element) => questionFocus.current!.elementIds.includes(element.id))) {
      questionFocus.current = null; setQuestionId(""); setAnswerOpen(false);
      setError("The focused elements were removed. Showing the full drawing.");
    }
    base.current = next; displayedBase.current = canonicalScene({ elements }); local.current = displayedBase.current; setState(next);
    if (!apiRef.current) return;
    installing.current = true;
    const app = apiRef.current.getAppState();
    const selectedElementIds = changingTopic || questionFocus.current ? {} : app.selectedElementIds;
    apiRef.current.updateScene({ elements: textLinks.project(questionFocus.current ? focusQuestionElements(elements, questionFocus.current.elementIds) : elements, selectedElementIds), appState: {
      isLoading: false,
      selectedElementIds,
      selectedGroupIds: changingTopic || questionFocus.current ? {} : app.selectedGroupIds,
      editingGroupId: changingTopic ? null : app.editingGroupId,
      scrollX: changingTopic ? 0 : app.scrollX, scrollY: changingTopic ? 0 : app.scrollY,
      zoom: app.zoom,
    }, captureUpdate: CaptureUpdateAction.NEVER });
    requestAnimationFrame(() => { installing.current = false; });
  }, [textLinks]);

  const post = useCallback(async (operation: "read" | "edit" | "seal", input: object, targetTopicId: string) => {
    const response = await fetch(`/${operation}`, { method: "POST",
      headers: { "Content-Type": "application/json", "x-whiteboard-instance": instance.current }, body: JSON.stringify({ ...input, topicId: targetTopicId }) });
    const result = await response.json() as Result;
    if (!response.ok) throw new Error(`HTTP ${response.status}: ${result.error ?? "Operation failed"}`);
    return result;
  }, []);

  const flush = useCallback(async () => {
    if (inFlight.current || blocked.current || !base.current || !displayedBase.current || !local.current) return;
    const sent = local.current, acknowledged = base.current;
    const operations = editorOperationsBetween(displayedBase.current, sent);
    if (!operations.length) { setPending(false); return; }
    inFlight.current = true; setPending(true);
    stream.current?.close(); stream.current = null;
    try {
      const result = parseState(await post("edit", { expectedVersionId: acknowledged.versionId, operations }, acknowledged.topicId));
      base.current = result; displayedBase.current = editorScene(result.scene); setState(result); setError(null);
      if (fingerprint(local.current) === fingerprint(sent)) {
        local.current = displayedBase.current; setPending(false);
      }
    } catch (failure) {
      blocked.current = true; setConflict(true); setPending(false);
      setError(`${String(failure)}. Local edits remain in this tab; download them before reloading working state.`);
    } finally {
      inFlight.current = false;
      resubscribe.current();
      if (!blocked.current && displayedBase.current && local.current && fingerprint(local.current) !== fingerprint(displayedBase.current)) {
        timer.current = setTimeout(() => void flush(), 50);
      }
    }
  }, [install, post]);

  useEffect(() => {
    if (!api) return;
    let disposed = false;
    void fetch("/health").then(async (response) => {
      const health = await response.json();
      if (health.service !== "optional-whiteboard/v1" || typeof health.defaultTopicId !== "string" ||
          typeof health.defaultProjectId !== "string") throw new Error("Wrong whiteboard service or missing project support.");
      instance.current = health.instanceId;
      setMemoryOnly(health.memoryOnly !== false);
      setProjectId(health.defaultProjectId);
      topicId.current = health.defaultTopicId;
      if (disposed) return;
      const subscribe = () => {
      stream.current?.close();
      const subscribedTopicId = topicId.current;
      const events = new EventSource(`/events?instanceId=${encodeURIComponent(instance.current)}&topicId=${encodeURIComponent(subscribedTopicId)}`);
      stream.current = events;
      events.addEventListener("projects", (event) => {
        if (stream.current !== events) return;
        try { setProjects(parseProjects(JSON.parse((event as MessageEvent<string>).data))); }
        catch (failure) { setError(String(failure)); }
      });
      events.addEventListener("topics", (event) => {
        if (stream.current !== events) return;
        try { setTopics(parseTopics(JSON.parse((event as MessageEvent<string>).data))); }
        catch (failure) { setError(String(failure)); }
      });
      events.addEventListener("questions", (event) => {
        if (stream.current !== events || subscribedTopicId !== topicId.current) return;
        try {
          const incoming: unknown = JSON.parse((event as MessageEvent<string>).data);
          if (!incoming || typeof incoming !== "object" || !("topicId" in incoming) || incoming.topicId !== subscribedTopicId ||
              !("questions" in incoming)) throw new Error("Invalid topic question data.");
          const catalog = parseQuestionCatalog({ [subscribedTopicId]: incoming.questions });
          setQuestions((previous) => new Map([...previous, ...catalog]));
          if (questionFocus.current) {
            const selected = catalog.get(subscribedTopicId)?.find((item) => item.id === questionFocus.current?.id);
            questionFocus.current = selected ?? null;
            if (!selected) { setQuestionId(""); setAnswerOpen(false); }
            if (base.current) install(base.current);
          }
        } catch (failure) { setError(String(failure)); }
      });
      events.addEventListener("queued-questions", event => {
        if (stream.current !== events) return;
        try { setQueuedQuestions(parseQuestionQueue(JSON.parse((event as MessageEvent<string>).data)).questions); }
        catch (failure) { setError(String(failure)); }
      });
      events.onmessage = ({ data }) => {
        if (stream.current !== events || subscribedTopicId !== topicId.current) return;
        try {
          const incoming = parseState(JSON.parse(data));
          if (incoming.topicId !== subscribedTopicId) throw new Error("Stream returned a different topic; current content was not replaced.");
          latest.current = incoming;
          if (!base.current) {
            install(incoming); apiRef.current?.history.clear();
            setMessage(`Topic: ${incoming.topicName}. ${health.memoryOnly === false ? "Saved to disk, including drafts and seals." : "RAM only; switching keeps drafts and seals, but restart loses them."}`);
            return;
          }
          if (inFlight.current || displayedBase.current && local.current && fingerprint(local.current) !== fingerprint(displayedBase.current)) return;
          if (blocked.current) return;
          if (incoming.versionId !== base.current.versionId) install(incoming);
          else { base.current = incoming; setState(incoming); }
        } catch (failure) { setError(String(failure)); }
      };
      events.onerror = () => {
        if (stream.current === events) setError("Connection unavailable. Reload only after this board is available again. Unsent local tab content is not automatically discarded.");
      };
      };
      resubscribe.current = subscribe;
      subscribe();
    }).catch((failure) => setError(String(failure)));
    return () => { disposed = true; stream.current?.close(); stream.current = null; resubscribe.current = () => {}; clearTimeout(timer.current); };
  }, [api, install]);

  useEffect(() => {
    const protect = (event: BeforeUnloadEvent) => {
      if (questionDraftRef.current || blocked.current || inFlight.current || displayedBase.current && local.current && fingerprint(displayedBase.current) !== fingerprint(local.current)) {
        event.preventDefault(); event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", protect);
    return () => window.removeEventListener("beforeunload", protect);
  }, []);

  const changed = useCallback((elements: readonly ExcalidrawElement[], appState: AppState) => {
    setInteracting(Boolean(appState.editingTextElement || appState.multiElement || appState.isResizing || appState.isRotating));
    const restored = apiRef.current ? textLinks.update(apiRef.current, elements, appState) : elements;
    if (questionFocus.current || installing.current || !base.current || !displayedBase.current) return;
    try {
      const scene = canonicalScene({ elements: restored.filter((element) => !element.isDeleted) });
      local.current = scene;
      if (blocked.current) { setPending(false); return; }
      if (fingerprint(scene) === fingerprint(displayedBase.current) && !inFlight.current) {
        clearTimeout(timer.current); setPending(false); return;
      }
      setPending(true); clearTimeout(timer.current);
      timer.current = setTimeout(() => void flush(), 60);
    } catch (failure) {
      blocked.current = true; setConflict(true); setPending(false); setError(`${String(failure)}. Unsupported local content was not submitted or discarded.`);
    }
  }, [flush, textLinks]);
  function downloadLocal() {
    const elements = questionFocus.current && base.current ? nativeElements(base.current.scene) : textLinks.restore(apiRef.current?.getSceneElements() ?? []);
    const blob = new Blob([JSON.stringify({ type: "excalidraw", version: 2, elements, files: {} })], { type: "application/json" });
    const url = URL.createObjectURL(blob), link = document.createElement("a");
    link.href = url; link.download = "whiteboard-local-copy.excalidraw"; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }
  async function seal() {
    if (!base.current || pending || inFlight.current || blocked.current) return;
    const inspected = base.current;
    if (sealRef.current === document.activeElement) moreRef.current?.querySelector("summary")?.focus();
    inFlight.current = true; setPending(true);
    stream.current?.close(); stream.current = null;
    try {
      const result = await post("seal", { expectedVersionId: inspected.versionId }, inspected.topicId);
      setMessage(`Sealed ${result.versionId}. The board remains editable; this is not approval.`);
      const sealed = { ...inspected, latestSealedVersionId: result.versionId, hasUnsealedChanges: false };
      base.current = sealed; setState(sealed);
      setError(null);
    } catch (failure) { setError(String(failure)); }
    finally {
      inFlight.current = false;
      const dirty = Boolean(displayedBase.current && local.current && fingerprint(displayedBase.current) !== fingerprint(local.current));
      setPending(dirty);
      resubscribe.current();
      if (dirty && !blocked.current) timer.current = setTimeout(() => void flush(), 50);
    }
  }
  async function resetToLatest() {
    if (!base.current || !apiRef.current || pending || inFlight.current || blocked.current) return;
    const inspected = base.current;
    const currentContent = () => canonicalScene({ elements: textLinks.restore(apiRef.current!.getSceneElements()) });
    const inspectedContent = fingerprint(currentContent());
    if (inspectedContent !== fingerprint(displayedBase.current)) {
      setError("Wait for this tab's edits to finish sending before resetting.");
      return;
    }
    inFlight.current = true; setResetting(true); setPending(true); clearTimeout(timer.current);
    stream.current?.close(); stream.current = null;
    let keepLocal = false;
    const unchangedLocalContent = () => {
      try { return fingerprint(currentContent()) === inspectedContent; }
      catch (failure) { keepLocal = true; throw failure; }
    };
    try {
      const sealed = await post("read", { target: "latest" }, inspected.topicId);
      const edit = latestSealedEdit(inspected, sealed);
      if (edit.operations.length && !window.confirm(
        `Discard unsealed changes and restore the latest sealed content (${sealed.versionId})? All sealed versions are kept. This does not seal the restored working board.`,
      )) return;
      if (!unchangedLocalContent()) {
        keepLocal = true;
        throw new Error("Local content changed while resetting. No reset was submitted.");
      }
      const result = parseState(await post("edit", edit, inspected.topicId));
      if (!unchangedLocalContent()) {
        base.current = result; displayedBase.current = editorScene(result.scene); setState(result); keepLocal = true;
        throw new Error("Working content was reset, but newer local edits remain in this tab. Download them before reloading working state.");
      }
      install(result);
      setError(null);
      setMessage(edit.operations.length
        ? `Restored content from ${sealed.versionId}. All seals are kept; the restored working version is unsealed.`
        : "Working content already matches the latest seal. Nothing changed.");
    } catch (failure) {
      if (blocked.current || local.current && fingerprint(local.current) !== inspectedContent) keepLocal = true;
      if (keepLocal) { blocked.current = true; setConflict(true); }
      setError(String(failure));
    } finally {
      inFlight.current = false; setResetting(false);
      const dirty = Boolean(displayedBase.current && local.current && fingerprint(displayedBase.current) !== fingerprint(local.current));
      setPending(dirty && !blocked.current);
      resubscribe.current();
      if (dirty && !blocked.current) timer.current = setTimeout(() => void flush(), 50);
    }
  }
  function fitDiagram() {
    const editor = apiRef.current;
    if (!editor) return;
    const elements = editor.getSceneElements();
    if (!elements.length) { setMessage("The board is empty; there is no diagram to fit."); return; }
    const region = boardRef.current;
    if (!region) return;
    const bounds = region.getBoundingClientRect();
    const toolbar = region.querySelector(".App-toolbar")?.getBoundingClientRect();
    const properties = region.querySelector(".App-menu__left")?.getBoundingClientRect();
    const sidebar = region.querySelector(".sidebar")?.getBoundingClientRect();
    const footer = region.querySelector("footer")?.getBoundingClientRect();
    editor.scrollToContent(elements, {
      fitToViewport: true, viewportZoomFactor: 0.8, animate: false,
      canvasOffsets: {
        top: Math.max(16, (toolbar?.bottom ?? bounds.top) - bounds.top + 16),
        left: Math.max(16, (properties?.right ?? bounds.left) - bounds.left + 16),
        right: Math.max(16, bounds.right - (sidebar?.left ?? bounds.right) + 16),
        bottom: Math.max(16, bounds.bottom - (footer?.top ?? bounds.bottom) + 16),
      },
    });
    setMessage("Fitted this topic's whole diagram, including text and ink. Content and versions are unchanged.");
  }
  function canSwitchTopic() {
    if (questionDraftRef.current) {
      setQueuedQuestionsOpen(true); setError("Save or cancel the unsaved question before changing topics. Its original project and topic are kept.");
      return false;
    }
    const editor = apiRef.current;
    const applyingEditableScene = installing.current && !questionFocus.current;
    if (!editor || !base.current || inFlight.current || orderingRef.current || applyingEditableScene || pending || blocked.current) return false;
    const app = editor.getAppState();
    if (app.editingTextElement || app.multiElement || app.isResizing || app.isRotating) {
      setError("Finish the current canvas interaction before changing topics."); return false;
    }
    try {
      if (!questionFocus.current && fingerprint(canonicalScene({ elements: textLinks.restore(editor.getSceneElements()) })) !== fingerprint(displayedBase.current)) {
        setError("Wait for this topic's local edits to finish sending before changing topics."); return false;
      }
    } catch (failure) { setError(String(failure)); return false; }
    return true;
  }
  function selectQuestion(nextQuestionId: string) {
    if (!canSwitchTopic() || !base.current) return;
    const question = questions.get(topicId.current)?.find((item) => item.id === nextQuestionId);
    if (nextQuestionId && !question) { setError("This question is unavailable for the current topic."); return; }
    if (question && !apiRef.current?.getSceneElements().some((element) => question.elementIds.includes(element.id))) {
      setError("This question's elements are no longer in the drawing."); return;
    }
    questionFocus.current = question ?? null; setQuestionId(nextQuestionId); setAnswerOpen(!!question);
    install(base.current);
    setError(null);
    setMessage(question ? "Question highlighted. Choose Show all to edit the drawing." : "Showing the full drawing. Content and versions are unchanged.");
  }
  function changeTopic(nextTopicId: string) {
    clearTimeout(timer.current);
    stream.current?.close(); stream.current = null;
    questionFocus.current = null; setQuestionId(""); setAnswerOpen(false);
    topicId.current = nextTopicId;
    base.current = null; displayedBase.current = null; local.current = null; latest.current = null;
    setState(null); setError(null); setPending(false); setInteracting(false);
    apiRef.current?.history.clear();
    resubscribe.current();
  }
  function selectTopic(nextTopicId: string) {
    if (!topics.some((topic) => topic.topicId === nextTopicId && topic.projectId === projectId) ||
        nextTopicId === topicId.current || !canSwitchTopic()) return;
    projectTopics.current.set(projectId, nextTopicId);
    changeTopic(nextTopicId);
  }
  function selectProject(nextProjectId: string) {
    const project = projects.find((item) => item.projectId === nextProjectId);
    if (!project || nextProjectId === projectId || !canSwitchTopic()) return;
    projectTopics.current.set(projectId, topicId.current);
    const nextTopicId = projectTopics.current.get(nextProjectId) ?? project.defaultTopicId;
    if (!topics.some((topic) => topic.topicId === nextTopicId && topic.projectId === nextProjectId)) {
      setError("This project's topic is unavailable. The current drawing was not replaced.");
      return;
    }
    setProjectId(nextProjectId);
    changeTopic(nextTopicId);
  }
  async function createItem(kind: "topic" | "project") {
    if (!canSwitchTopic()) return;
    const name = window.prompt(kind === "topic" ? "Name the new discussion topic (up to 80 characters):" : "Name the new project (up to 100 characters):");
    if (name === null) return;
    const goal = kind === "project" ? window.prompt("What is this project's goal? (up to 2000 characters)") : undefined;
    if (goal === null) return;
    if (!canSwitchTopic()) return;
    inFlight.current = true; setCreating(true);
    try {
      const response = await fetch(kind === "topic" ? "/topics" : "/projects", { method: "POST",
        headers: { "Content-Type": "application/json", "x-whiteboard-instance": instance.current },
        body: JSON.stringify(kind === "topic" ? { name, projectId } : { name, goal }) });
      const created: unknown = await response.json();
      if (!response.ok) {
        const detail = created && typeof created === "object" && "error" in created ? String(created.error) : `${kind} creation failed.`;
        throw new Error(detail);
      }
      if (kind === "topic") {
        const [topic] = parseTopics({ topics: [created] });
        setTopics((current) => current.some((existing) => existing.topicId === topic.topicId) ? current : [...current, topic]);
      } else {
        const [project] = parseProjects({ projects: [created] });
        setProjects((current) => current.some((existing) => existing.projectId === project.projectId) ? current : [...current, project]);
        setTopics((current) => current.some((topic) => topic.topicId === project.defaultTopicId) ? current :
          [...current, { topicId: project.defaultTopicId, projectId: project.projectId, name: "Main" }]);
      }
      setError(null); setMessage(`Created "${name}". Select it from ${kind === "topic" ? "Topics" : "Projects"}; the current drawing stays here.`);
    } catch (failure) { setError(String(failure)); }
    finally {
      inFlight.current = false; setCreating(false);
      resubscribe.current();
      if (!blocked.current && displayedBase.current && local.current && fingerprint(local.current) !== fingerprint(displayedBase.current)) {
        setPending(true); timer.current = setTimeout(() => void flush(), 50);
      }
    }
  }
  async function reorderItems(kind: "projects" | "topics", expectedOrder: string[], order: string[]) {
    if (!canSwitchTopic()) throw new Error("Wait for the current canvas operation before reordering.");
    orderingRef.current = true;
    setOrdering(true);
    try {
      const response = await fetch(`/${kind}/reorder`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-whiteboard-instance": instance.current },
        body: JSON.stringify({ expectedOrder, order, ...(kind === "topics" ? { projectId } : {}) }),
      });
      const result: unknown = await response.json();
      if (!response.ok) {
        const detail = result && typeof result === "object" && "error" in result ? String(result.error) : "Reordering failed.";
        throw new Error(detail);
      }
      if (kind === "projects") parseProjects(result);
      else parseTopics(result);
      setError(current => current?.startsWith("Order not saved.") ? null : current);
    } catch (failure) {
      setError(`Order not saved. ${String(failure)}`);
      throw failure;
    } finally {
      orderingRef.current = false;
      setOrdering(false);
    }
  }
  const selectedProject = projects.find((project) => project.projectId === projectId);
  function revisitQueuedQuestion(question: QueuedQuestionView) {
    if (!canSwitchTopic()) return false;
    if (!topics.some(item => item.topicId === question.topicId && item.projectId === question.projectId)) {
      setError("This question's original topic is unavailable. It was not moved to another topic."); return false;
    }
    projectTopics.current.set(projectId, topicId.current);
    projectTopics.current.set(question.projectId, question.topicId);
    setProjectId(question.projectId);
    if (topicId.current !== question.topicId) changeTopic(question.topicId);
    else {
      questionFocus.current = null; setQuestionId(""); setAnswerOpen(false);
      if (base.current) install(base.current);
    }
    return true;
  }
  const selectedQuestion = questions.get(state?.topicId ?? "")?.find((question) => question.id === questionId);
  const activity = conflict ? "Local conflict" : resetting ? "Resetting..." : pending ? "Sending edits..." :
    creating ? "Creating..." : ordering ? "Saving order..." : state ? "" : "Connecting";
  const sealButton = state?.hasUnsealedChanges && <button ref={captureSeal}
    onClick={() => sealOverflow ? moreAction(() => void seal()) : void seal()}
    disabled={pending || conflict || creating || ordering}>Seal version</button>;
  return <div className="whiteboard">
    <header>
      <div className="whiteboard-toolbar" ref={toolbarRef}>
      <div className="toolbar-controls" ref={controlsRef}>
      <strong className="whiteboard-title">Whiteboard</strong>
      <div className="topic-control project-control">
        <ReorderableDropdown label="Project" value={projectId} items={projects.map(project => ({ id: project.projectId, name: project.name }))}
          disabled={!state || pending || conflict || creating || interacting || ordering}
          onSelect={selectProject}
          onReorder={(expected, order) => reorderItems("projects", expected, order)} />
      </div>
      <div className="topic-control">Topic
        <ReorderableDropdown key={projectId} label="Discussion topic" value={state?.topicId ?? topicId.current}
          items={topics.filter(topic => topic.projectId === projectId).map(topic => ({ id: topic.topicId, name: topic.name }))}
          disabled={!state || pending || conflict || creating || interacting || ordering}
          onSelect={selectTopic}
          onReorder={(expected, order) => reorderItems("topics", expected, order)} />
      </div>
      <label className="topic-control question-control">Question
        <select aria-label="Question" aria-describedby={questionId && answerOpen ? "question-answer-text" : undefined} value={questionId}
          disabled={!state || !questions.get(state.topicId)?.length || pending || conflict || creating || interacting || ordering}
          onChange={(event) => selectQuestion(event.target.value)}>
          <option value="">Show all</option>
          {(questions.get(state?.topicId ?? "") ?? []).map((question) => <option key={question.id} value={question.id}>{question.label}</option>)}
        </select>
      </label>
      <button className="secondary" aria-expanded={answerOpen} aria-controls={selectedQuestion ? "question-answer-panel" : undefined}
        disabled={!questionId} onClick={() => setAnswerOpen((open) => !open)}>Answer</button>
      </div>
      <div className="board-actions" ref={actionsRef} data-seal-overflow={sealOverflow}>
      <span className="board-status" role="status" title={activity || undefined}>{activity && <>
        <span className="status-text">{activity}</span>
        {conflict ? <svg className="status-error" viewBox="0 0 18 18" aria-hidden="true"><path d="M9 4v6m0 3v1" /></svg> :
          <svg className="status-spinner" viewBox="0 0 18 18" aria-hidden="true"><circle cx="9" cy="9" r="6" /></svg>}
      </>}</span>
      <span className="seal-slot" ref={sealSlotRef}>{!sealOverflow && sealButton}</span>
      <details className="more-menu" ref={moreRef}>
        <summary aria-controls="whiteboard-more-actions">More</summary>
        <div id="whiteboard-more-actions" className="more-actions" role="group" aria-label="More actions">
          {sealOverflow && sealButton}
          <button className="secondary" onClick={() => moreAction(() => void createItem("project"))} disabled={!state || pending || conflict || creating || interacting || ordering}>New project</button>
          <button className="secondary" onClick={() => moreAction(() => void createItem("topic"))} disabled={!state || pending || conflict || creating || interacting || ordering}>New topic</button>
          <button className="secondary" onClick={() => moreAction(fitDiagram)} disabled={!state}>Fit diagram</button>
          <button className="secondary" onClick={() => moreAction(() => void resetToLatest())} disabled={!state || pending || conflict || creating || !!questionId || ordering}>Reset to latest sealed</button>
          <span className="memory">{memoryOnly ? "Memory only" : "Saved to disk"}</span>
          <span className="version" title={state?.versionId}>Working: {state?.versionId ?? "connecting"}</span>
        </div>
      </details>
      </div>
      </div>
      <p className="project-goal" aria-label="Project goal"><strong>Goal</strong>{" "}{selectedProject?.goal || "No goal set."}</p>
    </header>
    <main ref={boardRef} className={drawingToolsCollapsed ? "drawing-tools-collapsed" : undefined}><Excalidraw excalidrawAPI={captureApi} onChange={changed} aiEnabled={false} validateEmbeddable={false}
      theme="light" name="Brainstorm whiteboard" viewModeEnabled={!state || !!questionId}
      renderTopRightUI={() => <button type="button" className="queued-questions-toggle" title="Questions" aria-label="Questions"
        aria-expanded={queuedQuestionsOpen} onClick={() => setQueuedQuestionsOpen(value => !value)}>
        <span aria-hidden="true">?</span> Questions{queuedQuestions.length > 0 && <span className="question-count">{queuedQuestions.length}</span>}
        {questionDraft && <span className="question-draft-indicator" title="Unsaved question" aria-label="Unsaved question">*</span>}
      </button>}
      UIOptions={{ tools: { image: false }, canvasActions: { loadScene: false, saveToActiveFile: false, export: false } }}>
      <MainMenu><MainMenu.Item onSelect={downloadLocal}>Download explicit local copy</MainMenu.Item>{!questionId && <MainMenu.DefaultItems.ClearCanvas />}<MainMenu.DefaultItems.Help /></MainMenu>
    </Excalidraw>
      <TextLinks api={api} projection={textLinks} />
      <QueuedQuestions api={api} container={boardRef} instanceId={instance.current}
        topic={state && selectedProject ? { topicId: state.topicId, projectId, name: state.topicName, projectName: selectedProject.name } : null}
        questions={queuedQuestions} open={queuedQuestionsOpen} onOpenChange={setQueuedQuestionsOpen}
        onDraftChange={dirty => {
          questionDraftRef.current = dirty; setQuestionDraft(dirty);
          if (!dirty) setError(value => value?.startsWith("Save or cancel the unsaved question") ? null : value);
        }}
        onNavigate={revisitQueuedQuestion} onSaved={queue => setQueuedQuestions(previous =>
          [...new Map([...previous, ...queue.questions].map(question => [question.id, question])).values()])} />
      <DrawingToolbarToggle container={boardRef} collapsed={drawingToolsCollapsed} onToggle={() => setDrawingToolsCollapsed(value => !value)} />
      {selectedQuestion && <aside id="question-answer-panel" className="question-answer" hidden={!answerOpen} aria-labelledby="question-answer-heading">
        <h2 id="question-answer-heading">Answer</h2>
        <p id="question-answer-text">{selectedQuestion.answer}</p>
      </aside>}
    </main>
    <footer id="whiteboard-message" role={error ? "alert" : undefined}>{error ?? message}
      {conflict && <><button onClick={downloadLocal}>Download local edits</button><button onClick={() => {
        if (!window.confirm("Discard this tab's local edits and load the authoritative working board?")) return;
        if (!latest.current) { setError("No current working state is available."); return; }
        blocked.current = false; setConflict(false); setPending(false); setError(null); install(latest.current);
      }}>Reload working state</button></>}
    </footer>
  </div>;
}

async function renderCapture() {
  try {
    const token = new URLSearchParams(location.search).get("token");
    const response = await fetch(`/render-job/${encodeURIComponent(token ?? "")}`);
    if (!response.ok) throw new Error("Captured seal is unavailable.");
    const capture = await response.json() as { topicId: string; versionId: string; scene: Scene };
    const scene = canonicalScene(capture.scene);
    await document.fonts.ready;
    let blob: Blob;
    if (!scene.elements.length) {
      const canvas = document.createElement("canvas"); canvas.width = 320; canvas.height = 180;
      const context = canvas.getContext("2d"); if (!context) throw new Error("Canvas unavailable.");
      context.fillStyle = "#fff"; context.fillRect(0, 0, canvas.width, canvas.height);
      blob = await new Promise<Blob>((done, reject) => canvas.toBlob((value) => value ? done(value) : reject(new Error("Empty PNG failed."))));
    } else blob = await exportToBlob({ elements: nativeElements(scene).filter((element) => !element.isDeleted), files: {},
      appState: { exportBackground: true, viewBackgroundColor: "#ffffff" }, maxWidthOrHeight: 4096, exportPadding: 24 });
    const dataURL = await new Promise<string>((done, reject) => {
      const reader = new FileReader(); reader.onload = () => done(String(reader.result)); reader.onerror = reject; reader.readAsDataURL(blob);
    });
    const bitmap = await createImageBitmap(blob);
    window.__whiteboardRender = { topicId: capture.topicId, versionId: capture.versionId, dataURL, width: bitmap.width, height: bitmap.height };
    bitmap.close();
  } catch (failure) { window.__whiteboardRender = { error: String(failure) }; }
}
if (location.pathname === "/render") void renderCapture();
else {
  const root = document.getElementById("root");
  if (!root) throw new Error("Whiteboard root is missing.");
  createRoot(root).render(<Whiteboard />);
}
