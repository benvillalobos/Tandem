import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startWhiteboard } from "../server.mjs";

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "whiteboard-persistence-"));
  const assetsRoot = join(directory, "assets");
  await mkdir(assetsRoot);
  await writeFile(join(assetsRoot, "index.html"), "<html></html>");
  return { directory, assetsRoot, stateFile: join(directory, "board.json") };
}
async function post(owned, path, input) {
  const response = await fetch(new URL(path, owned.info.url), {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-whiteboard-instance": owned.info.instanceId },
    body: JSON.stringify(input),
  });
  const body = await response.json();
  return { status: response.status, body };
}

test("disk-backed restart retains topic IDs, exact seals, unsealed work and question revisions", async (t) => {
  const options = await fixture();
  let owned = await startWhiteboard(options);
  t.after(async () => { await owned.close(); await rm(options.directory, { recursive: true, force: true }); });
  const topic = (await post(owned, "topics", { name: "Lifecycle" })).body;
  const topicId = topic.topicId;
  const baseline = owned.topics.state(topicId);
  const edited = (await post(owned, "edit", {
    topicId, expectedVersionId: baseline.versionId,
    operations: [{ op: "add", element: { id: "note", type: "text", x: 10, y: 20, width: 200, height: 30, text: "Sealed" } }],
  })).body;
  await post(owned, "seal", { topicId, expectedVersionId: edited.versionId });
  const { effects, ...draft } = (await post(owned, "edit", {
    topicId, expectedVersionId: edited.versionId,
    operations: [{ op: "update", id: "note", set: { text: "Unsealed human edit" } }],
  })).body;
  const guide = owned.guides.read(topicId, draft.scene);
  const question = (await post(owned, "questions", {
    topicId, expectedRevision: guide.revision,
    questions: [{ id: "what", label: "What happens?", answer: "The host stops.", elementIds: ["note"] }],
  })).body;
  assert.equal(owned.info.memoryOnly, false);
  await assert.rejects(startWhiteboard(options), /EEXIST/);
  await owned.close();
  owned = await startWhiteboard(options);
  assert.deepEqual(owned.topics.state(topicId), draft);
  assert.equal(owned.topics.get(topicId).board.read().versionId, edited.versionId);
  assert.equal(owned.topics.get(topicId).board.read().hasUnsealedChanges, true);
  assert.equal(owned.topics.get(topicId).board.read({ target: baseline.versionId }).scene.elements.length, 0);
  assert.equal(owned.topics.get(topicId).board.read().scene.elements[0].text, "Sealed");
  assert.deepEqual(owned.guides.read(topicId, draft.scene), question);
  const removed = await post(owned, "edit", { topicId, expectedVersionId: draft.versionId, operations: [{ op: "remove", id: "note" }] });
  assert.equal(removed.status, 200);
  await owned.close();
  owned = await startWhiteboard(options);
  assert.deepEqual(owned.guides.read(topicId, owned.topics.state(topicId).scene).questions[0].missingElementIds, ["note"]);
});

test("failed persistence rejects a mutation and retains both memory and the previous disk state", async (t) => {
  const options = await fixture();
  const owned = await startWhiteboard(options);
  t.after(async () => { await owned.close(); await rm(options.directory, { recursive: true, force: true }); });
  const topic = (await post(owned, "topics", { name: "Keep order" })).body;
  const topicsBefore = owned.topics.list();
  const before = owned.topics.state();
  const bytes = await readFile(options.stateFile, "utf8");
  const held = join(options.directory, "held.json");
  await rename(options.stateFile, held);
  await mkdir(options.stateFile);
  const response = await post(owned, "edit", {
    expectedVersionId: before.versionId,
    operations: [{ op: "add", element: { id: "new", type: "text", x: 0, y: 0, width: 100, height: 20, text: "Do not lose" } }],
  });
  assert.equal(response.status, 500);
  assert.deepEqual(owned.topics.state(), before);
  const projectsBefore = owned.topics.listProjects();
  assert.equal((await post(owned, "projects", { name: "Not saved", goal: "Do not publish this project." })).status, 500);
  assert.deepEqual(owned.topics.listProjects(), projectsBefore);
  assert.equal((await post(owned, "topics/reorder", {
    projectId: "default-project", expectedOrder: ["default", topic.topicId], order: [topic.topicId, "default"],
  })).status, 500);
  assert.deepEqual(owned.topics.list(), topicsBefore);
  assert.equal(await readFile(held, "utf8"), bytes);
  await rm(options.stateFile, { recursive: true });
  await rename(held, options.stateFile);
  assert.equal((await post(owned, "edit", { expectedVersionId: before.versionId, operations: [] })).status, 200);
});

test("legacy board migration retains exact work and saves project ownership and goals across restart", async (t) => {
  const options = await fixture();
  let owned = await startWhiteboard(options);
  t.after(async () => { await owned.close(); await rm(options.directory, { recursive: true, force: true }); });
  const topic = (await post(owned, "topics", { name: "Existing drawing" })).body;
  const before = owned.topics.state(topic.topicId);
  const saved = JSON.parse(await readFile(options.stateFile, "utf8"));
  await owned.close();
  await writeFile(options.stateFile, JSON.stringify({
    format: 1, topics: saved.topics.map(({ projectId, ...topic }) => topic), guides: saved.guides,
  }));
  owned = await startWhiteboard(options);
  assert.deepEqual(owned.topics.state(topic.topicId), before);
  const migrated = JSON.parse(await readFile(options.stateFile, "utf8"));
  assert.equal(migrated.format, 3);
  assert.equal(migrated.projects.length, 1);
  assert.ok(migrated.topics.every(item => item.projectId === migrated.projects[0].projectId));
  const response = await post(owned, "projects", { name: "Unattended hosts", goal: "Execute scheduled work with no connected client." });
  assert.equal(response.status, 201);
  const project = response.body;
  const secondTopic = (await post(owned, "topics", { projectId: project.projectId, name: "Lifecycle" })).body;
  const projectTopicIds = owned.topics.list(project.projectId).topics.map(item => item.topicId);
  await owned.close();
  owned = await startWhiteboard(options);
  assert.deepEqual(owned.topics.getProject(project.projectId), project);
  assert.deepEqual(owned.topics.list(project.projectId).topics.map(item => item.topicId), projectTopicIds);
  assert.equal(owned.topics.get(secondTopic.topicId).projectId, project.projectId);
  assert.deepEqual(owned.topics.state(topic.topicId), before);
  const headers = { "x-whiteboard-instance": owned.info.instanceId };
  const list = await fetch(new URL(`topics?projectId=${project.projectId}`, owned.info.url), { headers });
  assert.deepEqual((await list.json()).topics.map(item => item.topicId), projectTopicIds);
  assert.equal((await fetch(new URL("topics?projectId=missing", owned.info.url), { headers })).status, 404);
  assert.equal((await post(owned, "topics", { projectId: "missing", name: "Orphan" })).status, 404);
  assert.equal((await fetch(new URL("projects", owned.info.url))).status, 403);
});

test("unreadable saved state is not replaced with an empty board", async (t) => {
  const options = await fixture();
  t.after(() => rm(options.directory, { recursive: true, force: true }));
  const bytes = '{"format":99,"topics":[],"guides":[]}';
  await writeFile(options.stateFile, bytes);
  await assert.rejects(startWhiteboard(options), /Unsupported saved/);
  assert.equal(await readFile(options.stateFile, "utf8"), bytes);
  await writeFile(options.stateFile, "null");
  await assert.rejects(startWhiteboard(options), /Unsupported saved/);
  assert.equal(await readFile(options.stateFile, "utf8"), "null");
  await writeFile(options.stateFile, JSON.stringify({ format: 1, topics: [{
    topicId: "default", name: "Main", savedBoard: { working: { versionId: "draft", scene: { elements: [] } }, latest: "missing", seals: [] },
  }], guides: [] }));
  await assert.rejects(startWhiteboard(options), /sealed versions/);
});
test("HTTP ordering persists through restart without changing drawings, defaults or question revisions", async (t) => {
  const options = await fixture();
  let owned = await startWhiteboard(options);
  t.after(async () => { await owned.close(); await rm(options.directory, { recursive: true, force: true }); });
  const topic = (await post(owned, "topics", { name: "Move this" })).body;
  const other = (await post(owned, "projects", { name: "Other", goal: "Another goal" })).body;
  const originalBoards = new Map(owned.topics.exportState().map(topic => [topic.topicId, topic.savedBoard]));
  const guideBefore = owned.guides.read(topic.topicId, owned.topics.state(topic.topicId).scene);
  const topicOrder = [topic.topicId, "default"];
  const response = await post(owned, "topics/reorder", {
    projectId: "default-project", expectedOrder: ["default", topic.topicId], order: topicOrder,
  });
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.topics.filter(topic => topic.projectId === "default-project").map(topic => topic.topicId), topicOrder);
  assert.equal((await post(owned, "topics/reorder", {
    projectId: "default-project", expectedOrder: ["default", topic.topicId], order: topicOrder,
  })).status, 409);
  const projectOrder = [other.projectId, "default-project"];
  assert.equal((await post(owned, "projects/reorder", { expectedOrder: ["default-project", other.projectId], order: projectOrder })).status, 200);
  assert.equal((await post(owned, "topics/reorder", { expectedOrder: topicOrder, order: topicOrder })).status, 400);
  await owned.close();
  owned = await startWhiteboard(options);
  assert.deepEqual(owned.topics.listProjects().projects.map(project => project.projectId), projectOrder);
  assert.deepEqual(owned.topics.list("default-project").topics.map(topic => topic.topicId), topicOrder);
  assert.equal(owned.topics.list("default-project").defaultTopicId, "default");
  assert.deepEqual(owned.guides.read(topic.topicId, owned.topics.state(topic.topicId).scene), guideBefore);
  for (const topic of owned.topics.exportState()) assert.deepEqual(topic.savedBoard, originalBoards.get(topic.topicId));
});

test("queued questions preserve independent drawing and guide history, scope, missing anchors and idempotent retries across restart", async t => {
    const options = await fixture();
    let owned = await startWhiteboard(options);
    t.after(async () => { await owned.close(); await rm(options.directory, { recursive: true, force: true }); });
    const project = (await post(owned, "projects", { name: "Other", goal: "Keep questions separate" })).body;
    const topic = (await post(owned, "topics", { name: "Learning pass" })).body;
    const edit = (await post(owned, "edit", { topicId: topic.topicId, expectedVersionId: owned.topics.state(topic.topicId).versionId,
      operations: [{ op: "add", element: { id: "anchor", type: "rectangle", x: 10, y: 20, width: 100, height: 50 } }] })).body;
    const guide = owned.guides.read(topic.topicId, edit.scene);
    await post(owned, "questions", { topicId: topic.topicId, expectedRevision: guide.revision,
      questions: [{ id: "answered", label: "Existing guide", answer: "Keep this answer", elementIds: ["anchor"] }] });
    const before = JSON.parse(await readFile(options.stateFile, "utf8"));
    const input = { id: "asked-once", projectId: topic.projectId, topicId: topic.topicId, text: "Why does this host stay alive?\nA second line.",
      anchor: { elementId: "anchor", x: 110, y: 20 } };
    const first = await post(owned, "queued-questions", input);
    assert.equal(first.status, 200);
    const get = async query => {
      const response = await fetch(new URL(`queued-questions${query}`, owned.info.url), { headers: { "x-whiteboard-instance": owned.info.instanceId } });
      return { status: response.status, body: await response.json() };
    };
    assert.equal((await fetch(new URL("queued-questions", owned.info.url))).status, 403);
    assert.deepEqual((await post(owned, "queued-questions", input)).body, first.body, "A lost response can be retried without duplication.");
    assert.equal((await post(owned, "queued-questions", { ...input, text: "Different" })).status, 409);
    assert.equal((await post(owned, "queued-questions", { ...input, id: "foreign", projectId: project.projectId })).status, 422);
    assert.equal((await post(owned, "queued-questions", { ...input, id: "empty", text: " " })).status, 422);
    assert.equal((await post(owned, "queued-questions", { ...input, id: "bad", anchor: { elementId: null, x: null, y: 2 } })).status, 422);
    assert.equal((await get(`?projectId=${project.projectId}`)).body.questions.length, 0);
    assert.equal((await get(`?projectId=${project.projectId}&topicId=${topic.topicId}`)).status, 422);
    assert.equal((await get("?topicId=missing")).status, 404);
    assert.equal((await get(`?topicId=${topic.topicId}`)).body.questions[0].topicName, "Learning pass");
    const after = JSON.parse(await readFile(options.stateFile, "utf8"));
    assert.deepEqual(after.topics, before.topics);
    assert.deepEqual(after.projects, before.projects);
    assert.deepEqual(after.guides, before.guides);
    const moved = (await post(owned, "edit", { topicId: topic.topicId, expectedVersionId: edit.versionId,
      operations: [{ op: "update", id: "anchor", set: { x: 310, y: 420 } }] })).body;
    assert.deepEqual((await get("")).body.questions[0].position, { x: 410, y: 420, missingElement: false });
    await post(owned, "edit", { topicId: topic.topicId, expectedVersionId: moved.versionId, operations: [{ op: "remove", id: "anchor" }] });
    const missing = (await get("")).body;
    assert.deepEqual(missing.questions[0].position, { x: 110, y: 20, missingElement: true });
    assert.equal((await post(owned, "queued-questions", { id: "blank", projectId: project.projectId, topicId: project.defaultTopicId,
      text: "A canvas question", anchor: { elementId: null, x: -40, y: 200 } })).status, 200);
    const expected = (await get("")).body;
    await owned.close(); owned = await startWhiteboard(options);
    assert.deepEqual((await get("")).body, expected);
    assert.equal((await get(`?projectId=${project.projectId}`)).body.questions[0].id, "blank");
    assert.deepEqual(owned.guides.exportState(), before.guides);
  });

test("a failed queued-question save rolls back memory and disk and can be retried without losing text", async t => {
    const options = await fixture();
    const owned = await startWhiteboard(options);
    t.after(async () => { await owned.close(); await rm(options.directory, { recursive: true, force: true }); });
    const bytes = await readFile(options.stateFile, "utf8");
    const held = join(options.directory, "held-queue.json");
    await rename(options.stateFile, held); await mkdir(options.stateFile);
    const input = { id: "retry", projectId: "default-project", topicId: "default", text: "Keep my unsaved question",
      anchor: { elementId: null, x: 5, y: 15 } };
    assert.equal((await post(owned, "queued-questions", input)).status, 500);
    const readQueue = () => fetch(new URL("queued-questions", owned.info.url), { headers: { "x-whiteboard-instance": owned.info.instanceId } }).then(response => response.json());
    assert.equal((await readQueue()).questions.length, 0);
    assert.equal(await readFile(held, "utf8"), bytes);
    await rm(options.stateFile, { recursive: true }); await rename(held, options.stateFile);
    assert.equal((await post(owned, "queued-questions", input)).status, 200);
    assert.equal((await readQueue()).questions[0].text, input.text);
  });
