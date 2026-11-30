import { randomUUID } from "node:crypto";
import { BoardError, isRecord } from "./scene.mjs";

const invalid = (message) => { throw new BoardError(422, message); };
const nonempty = (value) => typeof value === "string" && value.trim().length > 0;
function identifiers(values, label, allowEmpty = false) {
  if (!Array.isArray(values) || !allowEmpty && !values.length || values.length > 3000 ||
      !values.every(nonempty) || new Set(values).size !== values.length) invalid(`Use unique nonempty ${label}.`);
  return [...values];
}
function rows(values, label) {
  if (!Array.isArray(values) || values.length > 1000) invalid(`Use an array of ${label}.`);
  const ids = new Set();
  for (const value of values) {
    if (!isRecord(value) || !nonempty(value.id) || ids.has(value.id)) invalid(`Use unique ${label} IDs.`);
    ids.add(value.id);
  }
}
export function createGuides(saved = [], topics) {
  const states = new Map();
  const get = (topicId) => {
    if (!states.has(topicId)) states.set(topicId, { topicId, revision: `q-${randomUUID()}`, paths: [], questions: [] });
    return states.get(topicId);
  };
  const guides = {
    exportState() { return structuredClone([...states.values()]); },
    read(topicId, scene) {
      const state = structuredClone(get(topicId)), paths = new Map(state.paths.map((item) => [item.id, item.elementIds]));
      const existing = new Set(scene.elements.map((element) => element.id));
      return { ...state, questions: state.questions.map((question) => {
        const resolvedElementIds = [...new Set([...question.elementIds, ...question.pathIds.flatMap((id) => paths.get(id))])];
        return { ...question, resolvedElementIds, missingElementIds: resolvedElementIds.filter((id) => !existing.has(id)) };
      }) };
    },
    update(topicId, input, scene) {
      if (!isRecord(input) || Object.keys(input).some((key) => !["expectedRevision", "paths", "questions"].includes(key))) invalid("Use expectedRevision, paths and questions.");
      const previous = get(topicId);
      if (input.expectedRevision !== previous.revision) throw new BoardError(409, "Question data changed. Read and reconcile before updating.");
      const next = { topicId, revision: `q-${randomUUID()}`,
        paths: Object.hasOwn(input, "paths") ? input.paths : previous.paths,
        questions: Object.hasOwn(input, "questions") ? input.questions : previous.questions };
      rows(next.paths, "path"); rows(next.questions, "question");
      const existing = new Set(scene.elements.map((element) => element.id));
      const checkElements = (ids, previousIds = []) => {
        for (const id of ids) if (!existing.has(id) && !previousIds.includes(id)) invalid(`Unknown diagram element: ${id}`);
        return ids;
      };
      next.paths = next.paths.map((item) => {
        if (Object.keys(item).some((key) => !["id", "elementIds"].includes(key))) invalid("A path has only id and elementIds.");
        return { id: item.id, elementIds: checkElements(identifiers(item.elementIds, "path elements"),
          previous.paths.find((path) => path.id === item.id)?.elementIds) };
      });
      const paths = new Set(next.paths.map((item) => item.id));
      next.questions = next.questions.map((item) => {
        if (Object.keys(item).some((key) => !["id", "label", "answer", "elementIds", "pathIds", "resolvedElementIds", "missingElementIds"].includes(key)) ||
            !nonempty(item.label) || !nonempty(item.answer)) invalid("A question needs id, label, answer and elementIds or pathIds.");
        const elementIds = checkElements(identifiers(item.elementIds === undefined ? [] : item.elementIds, "question elements", true),
          previous.questions.find((question) => question.id === item.id)?.elementIds);
        const pathIds = identifiers(item.pathIds === undefined ? [] : item.pathIds, "question paths", true);
        if (!elementIds.length && !pathIds.length) invalid("A question must highlight at least one element or named path.");
        for (const id of pathIds) if (!paths.has(id)) invalid(`Unknown question path: ${id}`);
        return { id: item.id, label: item.label, answer: item.answer, elementIds, pathIds };
      });
      states.set(topicId, structuredClone(next));
      return this.read(topicId, scene);
    },
  };
  for (const state of saved) {
    if (!isRecord(state) || !nonempty(state.topicId) || !nonempty(state.revision) || states.has(state.topicId)) {
      throw new Error("Invalid or duplicate saved question guide.");
    }
    states.set(state.topicId, structuredClone(state));
    guides.update(state.topicId, { expectedRevision: state.revision, paths: state.paths, questions: state.questions },
      topics.get(state.topicId).board.state().scene);
    states.set(state.topicId, structuredClone(state));
  }
  return guides;
}
