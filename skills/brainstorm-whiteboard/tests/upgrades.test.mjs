import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createBoard } from "../shared/store.mjs";
import { canonicalScene } from "../shared/scene.mjs";
import { addBranch, authorActions, moveRow } from "../shared/authoring.mjs";
import { createGuides } from "../shared/guides.mjs";
import { startWhiteboard } from "../server.mjs";
import { flowElements } from "../scripts/example.mjs";
import { createHash } from "node:crypto";
import { loadBackups } from "../shared/backups.mjs";
import { createTopics } from "../shared/topics.mjs";

test("compact and delta reads preserve exact seals, support targeted IDs and reduce the payload", () => {
  const board = createBoard({ elements: flowElements() }), baseline = board.read();
  const inspected = board.read({ format: "compact" });
  assert.equal("scene" in inspected, false);
  assert.equal(inspected.elementCount, baseline.scene.elements.length);
  assert.ok(JSON.stringify(inspected).length < JSON.stringify(baseline).length / 2);
  const targeted = board.read({ format: "compact", ids: ["node-1", "arrow-1"] });
  assert.equal(targeted.elements.length, 2);
  assert.equal(targeted.elements.find((element) => element.id === "arrow-1").to, "node-2");
  assert.throws(() => board.read({ ids: ["missing"] }), /unavailable/);
  const edit = board.edit({ expectedVersionId: baseline.versionId, operations: [{ op: "update", id: "label-1", set: { text: "Changed" } }] });
  assert.equal(board.read({ format: "compact" }).versionId, baseline.versionId);
  assert.equal(board.read({ format: "compact" }).hasUnsealedChanges, true);
  board.seal({ expectedVersionId: edit.versionId });
  const delta = board.read({ format: "changes", compareTo: baseline.versionId });
  assert.equal("scene" in delta, false);
  assert.equal(delta.changes.changed[0].id, "label-1");
  assert.throws(() => board.read({ format: "changes" }), /requires compareTo/);
  assert.equal(board.read({ target: baseline.versionId }).scene.elements.find((element) => element.id === "label-1").text, "Idea");
});

test("branch creation and row movement keep native bindings, attached captions and unrelated elements", () => {
  const scene = canonicalScene({ elements: [...flowElements(),
    { id: "caption", type: "text", x: 80, y: 290, width: 100, height: 23, text: "app.ts" }] });
  const before = structuredClone(scene);
  const board = createBoard(scene);
  const moved = board.edit({ expectedVersionId: board.state().versionId,
    operations: moveRow(scene, { nodeIds: ["node-1", "node-2"], annotationIds: ["caption"], dx: 50, dy: 80 }) });
  const byId = new Map(moved.scene.elements.map((element) => [element.id, element]));
  assert.equal(byId.get("caption").y, 370);
  assert.equal(byId.get("label-1").y, scene.elements.find((element) => element.id === "label-1").y + 80);
  assert.deepEqual(byId.get("arrow-1").points, scene.elements.find((element) => element.id === "arrow-1").points);
  assert.notDeepEqual(byId.get("arrow-2").points, scene.elements.find((element) => element.id === "arrow-2").points);
  assert.deepEqual(byId.get("node-3"), scene.elements.find((element) => element.id === "node-3"));
  const source = canonicalScene({ elements: flowElements().filter((element) => ["node-1", "label-1"].includes(element.id))
    .map((element) => element.id === "node-1" ? { ...element, boundElements: [{ id: "label-1", type: "text" }], roughness: 1 } : { ...element, fontFamily: 5 }) });
  const branched = createBoard(source);
  const result = branched.edit({ expectedVersionId: branched.state().versionId,
    operations: addBranch(source, { fromId: "node-1", branches: [{ id: "yes", text: "Use editor" }, { id: "no", text: "Start standalone" }] }) });
  assert.equal(result.effects.added.length, 6);
  assert.equal(result.scene.elements.find((element) => element.id === "yes-label").fontFamily, 5);
  assert.equal(result.scene.elements.find((element) => element.id === "no").roughness, 1);
  assert.ok(result.scene.elements.find((element) => element.id === "no").y > result.scene.elements.find((element) => element.id === "yes").y);
  assert.throws(() => authorActions(scene, [{ type: "rename", options: { id: "label-1", text: "First" } }, { type: "remove", options: { id: "missing" } }]), /unknown/);
  assert.deepEqual(scene, before);
});

test("named question paths resolve across a full route, with independent revision guards and explicit missing elements", () => {
  const guides = createGuides(), scene = canonicalScene({ elements: flowElements() });
  const initial = guides.read("one", scene);
  const saved = guides.update("one", { expectedRevision: initial.revision,
    paths: [{ id: "route", elementIds: ["node-1", "arrow-1", "node-2"] }],
    questions: [{ id: "which", label: "Which host?", answer: "Reuse the editor.", pathIds: ["route"] }],
  }, scene);
  assert.deepEqual(saved.questions[0].resolvedElementIds, ["node-1", "arrow-1", "node-2"]);
  assert.equal(guides.read("two", scene).questions.length, 0);
  assert.throws(() => guides.update("one", { expectedRevision: initial.revision, questions: [] }, scene), /changed/);
  assert.throws(() => guides.update("one", { expectedRevision: saved.revision, paths: [] }, scene), /Unknown question path/);
  assert.equal(guides.read("one", scene).revision, saved.revision);
  assert.throws(() => guides.update("one", { expectedRevision: saved.revision, questions: null }, scene), /array/);
  assert.deepEqual(guides.read("one", { elements: [] }).questions[0].missingElementIds, ["node-1", "arrow-1", "node-2"]);
});

test("exported and reseeded named paths retain authority when their members shrink", () => {
  const scene = canonicalScene({ elements: flowElements() }), first = createGuides();
  const guide = first.update("one", { expectedRevision: first.read("one", scene).revision,
    paths: [{ id: "route", elementIds: ["node-1", "arrow-1", "node-2"] }],
    questions: [{ id: "reuse", label: "Which host?", answer: "Reuse it.", pathIds: ["route"] }] }, scene);
  const revised = first.update("one", { expectedRevision: guide.revision,
    questions: guide.questions.map((question) => ({ ...question, answer: "Revised without changing the route." })) }, scene);
  const restored = createGuides();
  const reseeded = restored.update("one", { expectedRevision: restored.read("one", scene).revision, paths: revised.paths,
    questions: revised.questions }, scene);
  const shrunk = restored.update("one", { expectedRevision: reseeded.revision,
    paths: [{ id: "route", elementIds: ["node-1"] }] }, scene);
  assert.deepEqual(shrunk.questions[0].elementIds, []);
  assert.deepEqual(shrunk.questions[0].resolvedElementIds, ["node-1"]);
});

test("deleted highlight elements do not block unrelated answer and path updates", () => {
  const scene = canonicalScene({ elements: flowElements() }), guides = createGuides();
  const initial = guides.update("one", { expectedRevision: guides.read("one", scene).revision,
    paths: [{ id: "route", elementIds: ["node-2", "node-3"] }],
    questions: [{ id: "old", label: "Old node?", answer: "Was here.", elementIds: ["node-3"] },
      { id: "next", label: "Which host?", answer: "Reuse it.", pathIds: ["route"] }] }, scene);
  const editedScene = { elements: scene.elements.filter((element) => element.id !== "node-3") };
  const updated = guides.update("one", { expectedRevision: initial.revision,
    questions: [{ id: "old", label: "Old node?", answer: "Was here.", elementIds: ["node-3"] },
      { id: "next", label: "Which host?", answer: "Updated answer.", pathIds: ["route"] }] }, editedScene);
  assert.equal(updated.questions[1].answer, "Updated answer.");
  assert.deepEqual(updated.questions[0].missingElementIds, ["node-3"]);
  const moved = guides.update("one", { expectedRevision: updated.revision,
    paths: [{ id: "route", elementIds: ["node-1"] }] }, editedScene);
  assert.deepEqual(moved.questions[1].resolvedElementIds, ["node-1"]);
  assert.throws(() => guides.update("one", { expectedRevision: moved.revision,
    paths: [{ id: "new", elementIds: ["missing"] }] }, editedScene), /Unknown diagram element/);
});

test("adding a branch to a node with a successor avoids occupied boxes and captions", () => {
  const scene = canonicalScene({ elements: [...flowElements(),
    { id: "caption", type: "text", x: 390, y: 310, width: 200, height: 23, text: "existing.ts" }] });
  const board = createBoard(scene);
  const changed = board.edit({ expectedVersionId: board.state().versionId,
    operations: addBranch(scene, { fromId: "node-1", branches: [{ id: "new", text: "Missing branch" }] }) });
  const added = changed.scene.elements.find((element) => element.id === "new");
  assert.ok(added.y >= 333, "New branch must clear both the existing successor and its caption.");
  for (const element of scene.elements) assert.deepEqual(changed.scene.elements.find((item) => item.id === element.id),
    element.id === "node-1" ? { ...element, boundElements: [...element.boundElements, { id: "node-1-new", type: "arrow" }].sort((a, b) => a.id.localeCompare(b.id)) } : element);
});

test("HTTP apply and CLI inspection keep conflict guards and never partially apply invalid authoring batches", async () => {
  const directory = await mkdtemp(join(tmpdir(), "whiteboard-api-"));
  await writeFile(join(directory, "index.html"), "<html></html>");
  const owned = await startWhiteboard({ assetsRoot: directory, initialTopics: [
    { topicId: "entry", name: "Entry points", scene: { elements: flowElements() } },
  ], initialGuides: [{ topicId: "entry", paths: [{ id: "startup", elementIds: ["node-1", "arrow-1"] }],
    questions: [{ id: "start", label: "Who starts it?", answer: "The app.", pathIds: ["startup"] }] }] });
  const operation = async (endpoint, body) => {
    const response = await fetch(new URL(endpoint, owned.info.url), { method: "POST",
      headers: { "Content-Type": "application/json", "x-whiteboard-instance": owned.info.instanceId }, body: JSON.stringify(body) });
    return { status: response.status, data: await response.json() };
  };
  try {
    const board = owned.topics.get("entry").board, before = board.state();
    assert.deepEqual(owned.guides.read("entry", before.scene).questions[0].resolvedElementIds, ["node-1", "arrow-1"]);
    const invalid = await operation("/apply", { topicId: "entry", expectedVersionId: before.versionId, includeImage: false, actions: [
      { type: "rename", options: { id: "label-1", text: "Must not apply" } }, { type: "remove", options: { id: "missing" } },
    ] });
    assert.equal(invalid.status, 422); assert.deepEqual(board.state(), before);
    const applied = await operation("/apply", { topicId: "entry", expectedVersionId: before.versionId, includeImage: false, actions: [
      { type: "rename", options: { id: "label-1", text: "Shared" } },
    ] });
    assert.equal(applied.status, 200);
    assert.equal(applied.data.sealed, true);
    assert.equal("scene" in applied.data, false);
    assert.equal(board.read().versionId, applied.data.versionId);
    assert.equal((await operation("/apply", { topicId: "entry", expectedVersionId: before.versionId, operations: [], includeImage: false })).status, 409);
    const draft = board.edit({ expectedVersionId: applied.data.versionId, operations: [{ op: "update", id: "label-2", set: { text: "Draft" } }] });
    assert.equal((await operation("/apply", { topicId: "entry", expectedVersionId: draft.versionId, operations: [], includeImage: false })).status, 409);
    assert.equal(board.state().hasUnsealedChanges, true);
    const guideBefore = owned.guides.read("entry", board.state().scene);
    const updated = await operation("/questions", { topicId: "entry", expectedRevision: guideBefore.revision, paths: [
      { id: "editor", elementIds: ["node-1", "arrow-1", "node-2"] },
    ], questions: [{ id: "windows", label: "Two windows?", answer: "One host.", pathIds: ["editor"] }] });
    assert.equal(updated.status, 200);
    assert.equal(board.state().versionId, draft.versionId);
    assert.equal((await operation("/questions", { topicId: "entry", expectedRevision: guideBefore.revision, questions: [] })).status, 409);
    const cli = fileURLToPath(new URL("../scripts/whiteboard.mjs", import.meta.url));
    const { stdout } = await promisify(execFile)(process.execPath, [cli, "inspect", "--url", owned.info.url, "--topic", "entry", "--ids", "label-1"]);
    assert.equal(JSON.parse(stdout).elements[0].text, "Shared");
    const questions = await promisify(execFile)(process.execPath, [cli, "questions", "--url", owned.info.url, "--topic", "entry"]);
    assert.equal(JSON.parse(questions.stdout).questions[0].resolvedElementIds.length, 3);
    const savedGuide = join(directory, "saved-guide.json");
    const exported = await promisify(execFile)(process.execPath, [cli, "questions", "--url", owned.info.url, "--topic", "entry", "--out", savedGuide]);
    assert.equal(JSON.parse(exported.stdout).path, savedGuide);
    assert.equal(JSON.parse(await readFile(savedGuide, "utf8")).paths[0].id, "editor");
    board.seal({ expectedVersionId: draft.versionId });
    const priorChannel = process.env.WHITEBOARD_BROWSER_CHANNEL;
    process.env.WHITEBOARD_BROWSER_CHANNEL = "test-missing-browser-channel";
    try {
      const failedImage = await operation("/apply", { topicId: "entry", expectedVersionId: draft.versionId,
        operations: [{ op: "update", id: "label-1", set: { text: "Applied despite image failure" } }] });
      assert.equal(failedImage.status, 503);
      assert.equal(failedImage.data.committed.versionId, board.read().versionId);
      assert.equal(board.read().scene.elements.find((element) => element.id === "label-1").text, "Applied despite image failure");
    } finally {
      if (priorChannel === undefined) delete process.env.WHITEBOARD_BROWSER_CHANNEL;
      else process.env.WHITEBOARD_BROWSER_CHANNEL = priorChannel;
    }
  } finally {
    await owned.close();
    await rm(directory, { recursive: true });
  }
});

test("backup loading verifies checksums and creates new seals without claiming historical versions", async () => {
  const directory = await mkdtemp(join(tmpdir(), "whiteboard-backup-"));
  try {
    const content = JSON.stringify({ type: "excalidraw", version: 2, elements: flowElements(), files: {} });
    const manifest = { topics: [{ topicId: "restored", name: "Restored", versionId: "old-seal", file: "board.excalidraw",
      sha256: createHash("sha256").update(content).digest("hex") }] };
    await writeFile(join(directory, "board.excalidraw"), content);
    await writeFile(join(directory, "manifest.json"), JSON.stringify(manifest));
    const topics = await loadBackups(directory);
    assert.deepEqual(topics[0].scene, canonicalScene({ elements: flowElements() }));
    const restored = createTopics(topics).get("restored").board;
    assert.notEqual(restored.read().versionId, "old-seal");
    assert.throws(() => restored.read({ target: "old-seal" }), /unavailable/);
    await writeFile(join(directory, "board.excalidraw"), content + " ");
    await assert.rejects(loadBackups(directory), /checksum mismatch/);
    manifest.topics[0].file = "..\\outside.excalidraw";
    await writeFile(join(directory, "manifest.json"), JSON.stringify(manifest));
    await assert.rejects(loadBackups(directory), /plain filenames/);
  } finally { await rm(directory, { recursive: true }); }
});
