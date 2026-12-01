import { BoardError, isRecord } from "./scene.mjs";

/** @typedef {{ elementId: string | null, x: number, y: number }} QuestionAnchor */
/** @typedef {{ id: string, projectId: string, topicId: string, text: string, anchor: QuestionAnchor, createdAt: string }} QueuedQuestion */
/** @typedef {QueuedQuestion & { projectName: string, topicName: string, position: { x: number, y: number, missingElement: boolean }, status: "unanswered" }} QueuedQuestionView */
const identifier = value => typeof value === "string" && value.trim().length > 0 && value.length <= 200;
const validAnchor = value => isRecord(value) && Object.keys(value).every(key => ["elementId", "x", "y"].includes(key)) &&
  (value.elementId === null || identifier(value.elementId)) && Number.isFinite(value.x) && Number.isFinite(value.y);
const validQuestion = value => isRecord(value) && ["id", "projectId", "topicId"].every(key => identifier(value[key])) &&
  typeof value.text === "string" && value.text.trim().length > 0 && value.text.length <= 10000 && validAnchor(value.anchor);

/**
 * @param {QuestionAnchor} anchor
 * @param {readonly {id: string, x: number, y: number, width: number, height: number, angle?: number, isDeleted?: boolean}[]} elements
 */
export function questionPosition(anchor, elements) {
  const element = anchor.elementId ? elements.find(item => item.id === anchor.elementId && !item.isDeleted) : undefined;
  if (!element) return { x: anchor.x, y: anchor.y, missingElement: anchor.elementId !== null };
  const angle = element.angle ?? 0;
  return {
    x: element.x + element.width / 2 + Math.cos(angle) * element.width / 2 + Math.sin(angle) * element.height / 2,
    y: element.y + element.height / 2 + Math.sin(angle) * element.width / 2 - Math.cos(angle) * element.height / 2,
    missingElement: false,
  };
}

/** @returns {{ revision: string, questions: QueuedQuestionView[] }} */
export function parseQuestionQueue(value) {
  if (!isRecord(value) || !identifier(value.revision) || !Array.isArray(value.questions)) throw new Error("Invalid queued question data.");
  const ids = new Set();
  for (const question of value.questions) {
    if (!validQuestion(question) || ids.has(question.id) || typeof question.createdAt !== "string" ||
        typeof question.projectName !== "string" || typeof question.topicName !== "string" || question.status !== "unanswered" ||
        !isRecord(question.position) || !Number.isFinite(question.position.x) || !Number.isFinite(question.position.y) ||
        typeof question.position.missingElement !== "boolean") throw new Error("Invalid queued question identity or context.");
    ids.add(question.id);
  }
  return value;
}

export function createQuestionQueue(saved, topics) {
  let state = saved ?? { revision: `queue-${crypto.randomUUID()}`, questions: [] };
  const validate = question => {
    if (!validQuestion(question)) throw new BoardError(422, "A question needs stable id, projectId, topicId, text (1-10000 characters) and a finite anchor.");
    if (topics.get(question.topicId).projectId !== question.projectId) throw new BoardError(422, "The question's topic does not belong to its project.");
  };
  if (!isRecord(state) || !identifier(state.revision) || !Array.isArray(state.questions)) throw new Error("Invalid saved question queue.");
  const ids = new Set();
  for (const question of state.questions) {
    validate(question);
    if (ids.has(question.id) || typeof question.createdAt !== "string" || !Number.isFinite(Date.parse(question.createdAt)) ||
        Object.keys(question).some(key => !["id", "projectId", "topicId", "text", "anchor", "createdAt"].includes(key))) {
      throw new Error("Invalid or duplicate saved queued question.");
    }
    ids.add(question.id);
  }
  state = structuredClone(state);
  return {
    exportState() { return structuredClone(state); },
    read({ projectId, topicId } = {}) {
      if (projectId !== undefined) topics.getProject(projectId);
      if (topicId !== undefined && projectId !== undefined && topics.get(topicId).projectId !== projectId) {
        throw new BoardError(422, "The requested topic does not belong to that project.");
      }
      if (topicId !== undefined) topics.get(topicId);
      return { revision: state.revision, questions: state.questions
        .filter(question => (projectId === undefined || question.projectId === projectId) && (topicId === undefined || question.topicId === topicId))
        .map(question => {
          const topic = topics.get(question.topicId), project = topics.getProject(question.projectId);
          return { ...structuredClone(question), projectName: project.name, topicName: topic.name, status: "unanswered",
            position: questionPosition(question.anchor, topic.board.state().scene.elements) };
        }) };
    },
    add(input) {
      if (!isRecord(input) || Object.keys(input).some(key => !["id", "projectId", "topicId", "text", "anchor"].includes(key))) {
        throw new BoardError(422, "Use id, projectId, topicId, text and anchor to queue a question.");
      }
      validate(input);
      const question = { id: input.id, projectId: input.projectId, topicId: input.topicId, text: input.text,
        anchor: { elementId: input.anchor.elementId, x: input.anchor.x, y: input.anchor.y } };
      const previous = state.questions.find(item => item.id === input.id);
      if (previous) {
        const { createdAt, ...original } = previous;
        if (JSON.stringify(original) !== JSON.stringify(question)) throw new BoardError(409, "That question ID was already saved with different content. Read the queue before reconciling.");
        return this.read();
      }
      state.questions.push({ ...structuredClone(question), createdAt: new Date().toISOString() });
      state.revision = `queue-${crypto.randomUUID()}`;
      return this.read();
    },
  };
}
