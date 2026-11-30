import assert from "node:assert/strict";
import test from "node:test";
import { createTopics, DEFAULT_PROJECT_ID, DEFAULT_TOPIC_ID } from "../shared/topics.mjs";
import { flowElements } from "../scripts/example.mjs";

test("named topics have independent working scenes, seals, latest state and exact comparisons", () => {
  const pages = createTopics();
  const defaultBefore = pages.state();
  const a = pages.create({ name: "Architecture" }), b = pages.create({ name: "  Error flow  " });
  assert.equal(pages.get(b.topicId).name, "Error flow");
  assert.equal(pages.list().topics.length, 3);
  assert.equal(pages.list().defaultTopicId, DEFAULT_TOPIC_ID);
  assert.deepEqual(pages.state(), defaultBefore);
  const boardA = pages.get(a.topicId).board, boardB = pages.get(b.topicId).board;
  const bBefore = boardB.state(), baselineA = boardA.read();
  const edit = boardA.edit({ expectedVersionId: baselineA.versionId, operations: flowElements().map((element) => ({ op: "add", element })) });
  assert.deepEqual(boardB.state(), bBefore);
  boardA.seal({ expectedVersionId: edit.versionId });
  const sealedA = boardA.read();
  const pending = boardA.edit({ expectedVersionId: edit.versionId, operations: [{ op: "update", id: "label-2", set: { text: "Human discussion" } }] });
  assert.equal(boardA.read().hasUnsealedChanges, true);
  assert.equal(boardB.read().hasUnsealedChanges, false);
  boardA.seal({ expectedVersionId: pending.versionId });
  const diff = boardA.read({ compareTo: sealedA.versionId });
  assert.equal(diff.changes.changed[0].id, "label-2");
  assert.throws(() => boardB.read({ target: sealedA.versionId }), /unavailable or unsealed/);
  assert.throws(() => boardB.read({ compareTo: sealedA.versionId }), /unavailable or unsealed/);
  assert.throws(() => boardB.edit({ expectedVersionId: pending.versionId, operations: [] }), /Working version changed/);
  assert.deepEqual(boardB.state(), bBefore);
  assert.equal(pages.state(a.topicId).topicId, a.topicId);
  assert.equal(pages.state(a.topicId).topicName, "Architecture");
});
test("projects own their topics and retain their goals without moving another project's drawings", () => {
  const pages = createTopics();
  const original = pages.create({ name: "Original topic" });
  const before = pages.state(original.topicId);
  const project = pages.createProject({ name: "  Unattended hosts  ", goal: "  Run scheduled work without a client.  " });
  assert.equal(project.name, "Unattended hosts");
  assert.equal(project.goal, "Run scheduled work without a client.");
  assert.equal(pages.get(project.defaultTopicId).projectId, project.projectId);
  const topic = pages.create({ name: "Lifecycle", projectId: project.projectId });
  assert.deepEqual(pages.list(project.projectId).topics.map(item => item.topicId), [project.defaultTopicId, topic.topicId]);
  assert.equal(pages.list(project.projectId).defaultTopicId, project.defaultTopicId);
  assert.ok(pages.list(DEFAULT_PROJECT_ID).topics.every(item => item.projectId === DEFAULT_PROJECT_ID));
  assert.deepEqual(pages.state(original.topicId), before);
  assert.throws(() => pages.list("missing"), /unavailable/);
  assert.throws(() => pages.create({ name: "Orphan", projectId: "missing" }), /unavailable/);
  const projects = pages.listProjects();
  for (const input of [{ name: "", goal: "Goal" }, { name: "P", goal: " " }, { name: "P", goal: "x".repeat(2001) }]) {
    assert.throws(() => pages.createProject(input), /Create a project/);
  }
  assert.deepEqual(pages.listProjects(), projects);
  projects.projects[0].goal = "External mutation";
  assert.equal(pages.getProject().goal, "");
  const restored = createTopics(pages.exportState(), pages.listProjects().projects);
  assert.deepEqual(restored.listProjects(), pages.listProjects());
  assert.deepEqual(restored.exportState(), pages.exportState());
});
test("legacy topics migrate into one project and invalid saved ownership fails explicitly", () => {
  const legacy = createTopics();
  const topic = legacy.create({ name: "Keep me" });
  const exported = legacy.exportState().map(({ projectId, ...item }) => item);
  const migrated = createTopics(exported);
  assert.equal(migrated.get(topic.topicId).projectId, DEFAULT_PROJECT_ID);
  assert.deepEqual(migrated.get(topic.topicId).board.exportState(), legacy.get(topic.topicId).board.exportState());
  const projects = migrated.listProjects().projects;
  assert.throws(() => createTopics([{ ...exported[0], projectId: "unknown" }], projects), /existing project/);
  assert.throws(() => createTopics(migrated.exportState(), [{ ...projects[0], defaultTopicId: "missing" }]), /default topic/);
  assert.throws(() => createTopics(migrated.exportState(), []), /default project/);
});
test("unknown/invalid topic selection is not a fallback or creation", () => {
  const pages = createTopics(), before = pages.list();
  for (const id of ["missing", "", null, 123]) assert.throws(() => pages.get(id));
  for (const body of [{ name: "" }, { name: " " }, { name: "x".repeat(81) }, { name: 7 }, { name: "A", source: "file" }]) {
    assert.throws(() => pages.create(body), /nonempty name/);
  }
  assert.deepEqual(pages.list(), before);
  assert.equal(pages.get().topicId, DEFAULT_TOPIC_ID);
  assert.equal(createTopics().list().topics.length, 1);
});
test("reordering topics is project-scoped and preserves exact boards and fixed defaults across restore", () => {
  const pages = createTopics();
  const a = pages.create({ name: "A" });
  const other = pages.createProject({ name: "Other", goal: "Keep isolated" });
  const otherTopic = pages.create({ name: "Other drawing", projectId: other.projectId });
  const b = pages.create({ name: "B" });
  const edit = pages.get(a.topicId).board.edit({
    expectedVersionId: pages.state(a.topicId).versionId,
    operations: flowElements().map(element => ({ op: "add", element })),
  });
  assert.equal(pages.state(a.topicId).hasUnsealedChanges, true);
  const before = new Map(pages.exportState().map(topic => [topic.topicId, topic]));
  const expectedOrder = pages.list(DEFAULT_PROJECT_ID).topics.map(topic => topic.topicId);
  const order = [b.topicId, a.topicId, DEFAULT_TOPIC_ID];
  pages.reorderTopics(DEFAULT_PROJECT_ID, { order, expectedOrder });
  assert.deepEqual(pages.list(DEFAULT_PROJECT_ID).topics.map(topic => topic.topicId), order);
  assert.deepEqual(pages.list(other.projectId).topics.map(topic => topic.topicId), [other.defaultTopicId, otherTopic.topicId]);
  assert.equal(pages.list(DEFAULT_PROJECT_ID).defaultTopicId, DEFAULT_TOPIC_ID);
  for (const topic of pages.exportState()) assert.deepEqual(topic, before.get(topic.topicId));
  const projectOrder = [other.projectId, DEFAULT_PROJECT_ID];
  pages.reorderProjects({ expectedOrder: [DEFAULT_PROJECT_ID, other.projectId], order: projectOrder });
  const restored = createTopics(pages.exportState(), pages.listProjects().projects);
  assert.deepEqual(restored.listProjects().projects.map(project => project.projectId), projectOrder);
  assert.deepEqual(restored.list(DEFAULT_PROJECT_ID).topics.map(topic => topic.topicId), order);
  assert.deepEqual(restored.state(a.topicId), pages.state(a.topicId));
  assert.equal(restored.state(a.topicId).versionId, edit.versionId);
  assert.equal(restored.state().topicId, DEFAULT_TOPIC_ID);
});
test("reordering rejects stale, missing, duplicate and foreign IDs without losing list entries", () => {
  const pages = createTopics();
  const a = pages.create({ name: "A" });
  const order = [DEFAULT_TOPIC_ID, a.topicId];
  const original = pages.exportState();
  for (const badOrder of [[a.topicId], [a.topicId, a.topicId], [a.topicId, "missing"]]) {
    assert.throws(() => pages.reorderTopics(DEFAULT_PROJECT_ID, { expectedOrder: order, order: badOrder }), /exactly once/);
    assert.deepEqual(pages.exportState(), original);
  }
  assert.throws(() => pages.reorderTopics(DEFAULT_PROJECT_ID, { expectedOrder: [a.topicId], order }), /list changed/);
  assert.throws(() => pages.reorderProjects({ order: null, expectedOrder: [] }), /ID arrays/);
  const extra = pages.create({ name: "New while dragging" });
  assert.throws(() => pages.reorderTopics(DEFAULT_PROJECT_ID, { expectedOrder: order, order: [...order].reverse() }), /list changed/);
  assert.ok(pages.get(extra.topicId));
  const project = pages.createProject({ name: "Foreign", goal: "Keep ownership" });
  const now = pages.list(DEFAULT_PROJECT_ID).topics.map(topic => topic.topicId);
  assert.throws(() => pages.reorderTopics(DEFAULT_PROJECT_ID, { expectedOrder: now, order: [project.defaultTopicId, ...now.slice(1)] }), /exactly once/);
});
