import { randomUUID } from "node:crypto";
import { BoardError, isRecord } from "./scene.mjs";
import { createBoard } from "./store.mjs";

export const DEFAULT_TOPIC_ID = "default";
export const DEFAULT_PROJECT_ID = "default-project";
function reorder(map, currentIds, input) {
  if (!isRecord(input) || Object.keys(input).some(key => !["order", "expectedOrder"].includes(key)) ||
      !Array.isArray(input.order) || !Array.isArray(input.expectedOrder) ||
      !input.order.every(id => typeof id === "string") || !input.expectedOrder.every(id => typeof id === "string")) {
    throw new BoardError(400, "Reorder with order and expectedOrder ID arrays.");
  }
  if (JSON.stringify(currentIds) !== JSON.stringify(input.expectedOrder)) {
    throw new BoardError(409, "The list changed. Close and reopen the dropdown before reordering.");
  }
  const members = new Set(currentIds);
  if (input.order.length !== currentIds.length || new Set(input.order).size !== members.size ||
      !input.order.every(id => members.has(id))) {
    throw new BoardError(422, "The order must contain each existing item exactly once.");
  }
  let index = 0;
  const entries = [...map].map(([id, value]) => {
    if (!members.has(id)) return [id, value];
    const nextId = input.order[index++];
    return [nextId, map.get(nextId)];
  });
  map.clear();
  for (const [id, value] of entries) map.set(id, value);
}
export function createTopics(initialTopics = [], initialProjects) {
  const projects = new Map();
  for (const project of initialProjects ?? [{ projectId: DEFAULT_PROJECT_ID, name: "Main project", goal: "", defaultTopicId: DEFAULT_TOPIC_ID }]) {
    if (!isRecord(project) || typeof project.projectId !== "string" || !project.projectId ||
        typeof project.name !== "string" || !project.name.trim() || project.name.length > 100 ||
        typeof project.goal !== "string" || project.goal.length > 2000 ||
        typeof project.defaultTopicId !== "string" || !project.defaultTopicId || projects.has(project.projectId)) {
      throw new BoardError(400, "Invalid or duplicate imported project.");
    }
    projects.set(project.projectId, { projectId: project.projectId, name: project.name, goal: project.goal, defaultTopicId: project.defaultTopicId });
  }
  if (!projects.has(DEFAULT_PROJECT_ID)) throw new BoardError(400, "The default project is missing.");
  const topics = new Map();
  if (!initialTopics.some(topic => topic?.topicId === DEFAULT_TOPIC_ID)) {
    topics.set(DEFAULT_TOPIC_ID, { topicId: DEFAULT_TOPIC_ID, projectId: DEFAULT_PROJECT_ID, name: "Main", board: createBoard() });
  }
  const imported = new Set();
  for (const topic of initialTopics) {
    if (!isRecord(topic) || typeof topic.topicId !== "string" || !topic.topicId ||
        typeof topic.name !== "string" || !topic.name.trim() || topic.name.length > 80 || imported.has(topic.topicId)) {
      throw new BoardError(400, "Invalid or duplicate imported topic.");
    }
    imported.add(topic.topicId);
    const projectId = initialProjects === undefined ? DEFAULT_PROJECT_ID : topic.projectId;
    if (!projects.has(projectId)) throw new BoardError(400, "Imported topic must belong to an existing project.");
    topics.set(topic.topicId, { topicId: topic.topicId, projectId, name: topic.name, board: createBoard(topic.scene, topic.savedBoard) });
  }
  for (const project of projects.values()) {
    if (topics.get(project.defaultTopicId)?.projectId !== project.projectId) {
      throw new BoardError(400, "Each project's default topic must belong to that project.");
    }
  }
  return {
    exportState() { return [...topics.values()].map(({ topicId, projectId, name, board }) => ({ topicId, projectId, name, savedBoard: board.exportState() })); },
    listProjects() { return { defaultProjectId: DEFAULT_PROJECT_ID, projects: structuredClone([...projects.values()]) }; },
    reorderProjects(input) {
      reorder(projects, [...projects.keys()], input);
      return this.listProjects();
    },
    reorderTopics(projectId, input) {
      this.getProject(projectId);
      reorder(topics, this.list(projectId).topics.map(topic => topic.topicId), input);
      return this.list();
    },
    getProject(projectId = DEFAULT_PROJECT_ID) {
      if (typeof projectId !== "string" || !projectId) throw new BoardError(400, "A nonempty projectId is required.");
      const project = projects.get(projectId);
      if (!project) throw new BoardError(404, "Project is unavailable; no default project was substituted.");
      return structuredClone(project);
    },
    createProject(input) {
      if (!isRecord(input) || Object.keys(input).some((key) => !["name", "goal"].includes(key)) ||
          typeof input.name !== "string" || !input.name.trim() || input.name.trim().length > 100 ||
          typeof input.goal !== "string" || !input.goal.trim() || input.goal.trim().length > 2000) {
        throw new BoardError(400, "Create a project with a name of at most 100 characters and a goal of at most 2000 characters.");
      }
      const projectId = `project-${randomUUID()}`, topicId = `topic-${randomUUID()}`;
      const project = { projectId, name: input.name.trim(), goal: input.goal.trim(), defaultTopicId: topicId };
      projects.set(projectId, project);
      topics.set(topicId, { topicId, projectId, name: "Main", board: createBoard() });
      return structuredClone(project);
    },
    list(projectId) {
      const project = projectId === undefined ? undefined : this.getProject(projectId);
      return { defaultTopicId: project?.defaultTopicId ?? DEFAULT_TOPIC_ID,
        topics: [...topics.values()].filter((topic) => !project || topic.projectId === project.projectId)
          .map(({ topicId, projectId, name }) => ({ topicId, projectId, name })) };
    },
    get(topicId = DEFAULT_TOPIC_ID) {
      if (typeof topicId !== "string" || !topicId) throw new BoardError(400, "A nonempty topicId is required.");
      const topic = topics.get(topicId);
      if (!topic) throw new BoardError(404, "Topic is unavailable; no default topic was substituted.");
      return topic;
    },
    create(input) {
      if (!isRecord(input) || Object.keys(input).some((key) => !["name", "projectId"].includes(key)) ||
          typeof input.name !== "string" || !input.name.trim() || input.name.trim().length > 80) {
        throw new BoardError(400, "Create a topic with a nonempty name of at most 80 characters.");
      }
      const project = this.getProject(input.projectId);
      const topic = { topicId: `topic-${randomUUID()}`, projectId: project.projectId, name: input.name.trim(), board: createBoard() };
      topics.set(topic.topicId, topic);
      return { topicId: topic.topicId, projectId: topic.projectId, name: topic.name };
    },
    state(topicId = DEFAULT_TOPIC_ID) {
      const topic = this.get(topicId);
      return { topicId: topic.topicId, topicName: topic.name, ...topic.board.state() };
    },
  };
}
