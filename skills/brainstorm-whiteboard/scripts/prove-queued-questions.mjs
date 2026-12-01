import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";
import { execFile } from "node:child_process";
import { chromium, expect } from "@playwright/test";
import { startWhiteboard } from "../server.mjs";
import { selectDropdown } from "./example.mjs";

const { values } = parseArgs({ options: { out: { type: "string" } } });
if (!values.out) throw new Error("Provide --out for screenshots and the interaction video.");
await mkdir(values.out, { recursive: true });
const directory = await mkdtemp(join(tmpdir(), "whiteboard-queued-questions-"));
const options = { assetsRoot: fileURLToPath(new URL("../dist-queued/", import.meta.url)), stateFile: join(directory, "board.json") };
let owned = await startWhiteboard(options);
const browser = await chromium.launch({ headless: true,
  ...(process.platform === "win32" ? { channel: process.env.WHITEBOARD_BROWSER_CHANNEL ?? "msedge" } : {}) });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 },
  recordVideo: { dir: values.out, size: { width: 1440, height: 1000 } } });
const errors = [], edits = [];
const post = async (path, body) => {
  const response = await fetch(new URL(path, owned.info.url), { method: "POST",
    headers: { "Content-Type": "application/json", "x-whiteboard-instance": owned.info.instanceId }, body: JSON.stringify(body) });
  const result = await response.json();
  assert.equal(response.ok, true, result.error);
  return result;
};
const queue = async () => {
  const response = await fetch(new URL("queued-questions", owned.info.url), { headers: { "x-whiteboard-instance": owned.info.instanceId } });
  assert.equal(response.ok, true);
  return response.json();
};
try {
  const topic = await post("topics", { name: "Learning pass" });
  const other = await post("projects", { name: "Another project", goal: "Keep topic identities separate." });
  const shape = { id: "host", type: "rectangle", x: 320, y: 240, width: 240, height: 120,
    backgroundColor: "#e7f0fb", roughness: 1, roundness: { type: 3 } };
  const baseline = owned.topics.state(topic.topicId);
  const added = await post("edit", { topicId: topic.topicId, expectedVersionId: baseline.versionId, operations: [{ op: "add", element: shape }] });
  await post("seal", { topicId: topic.topicId, expectedVersionId: added.versionId });
  // Another project deliberately reuses the element ID.
  await post("edit", { topicId: other.defaultTopicId, expectedVersionId: owned.topics.state(other.defaultTopicId).versionId,
    operations: [{ op: "add", element: shape }] });
  const guide = owned.guides.read(topic.topicId, added.scene);
  await post("questions", { topicId: topic.topicId, expectedRevision: guide.revision,
    questions: [{ id: "existing-answer", label: "Existing answered guide", answer: "The answer remains unchanged.", elementIds: ["host"] }] });
  const savedBefore = JSON.parse(await readFile(options.stateFile, "utf8"));
  const page = await context.newPage();
  page.on("pageerror", error => errors.push(error.message));
  page.on("request", request => { if (new URL(request.url()).pathname === "/edit") edits.push(request.postDataJSON()); });
  await page.goto(owned.info.url);
  const topics = page.getByRole("combobox", { name: "Discussion topic" });
  const projects = page.getByRole("combobox", { name: "Project", exact: true });
  await expect(topics).toBeEnabled();
  await selectDropdown(topics, topic.topicId);
  await expect(page.locator(".version")).toHaveAttribute("title", added.versionId);
  savedBefore.guides = owned.guides.exportState();
  const canvas = page.locator("canvas.interactive");
  const composer = page.getByRole("dialog", { name: "Ask a question", exact: true });
  const input = page.getByRole("textbox", { name: "Your question", exact: true });
  const questionText = "Why does this host own the scheduled work?";
  await canvas.click({ button: "right", position: { x: 440, y: 300 } });
  await expect(page.locator(".context-menu [data-testid=copy]")).toBeVisible();
  await expect(page.locator(".context-menu [data-testid=deleteSelectedElements]")).toBeVisible();
  await expect(page.getByRole("button", { name: "Ask a question", exact: true })).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 650 });
  const nativeDelete = page.locator(".context-menu [data-testid=deleteSelectedElements] button");
  await nativeDelete.scrollIntoViewIfNeeded();
  await expect(nativeDelete).toBeInViewport();
  const menuBounds = await page.locator(".context-menu").boundingBox(), canvasBounds = await canvas.boundingBox();
  assert.ok(menuBounds.y + menuBounds.height <= canvasBounds.y + canvasBounds.height, "An added question row must not clip native menu actions.");
  await page.getByRole("button", { name: "Ask a question", exact: true }).scrollIntoViewIfNeeded();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.screenshot({ path: join(values.out, "element-context.png") });
  await page.getByRole("button", { name: "Ask a question", exact: true }).click();
  await expect(input).toBeFocused();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(composer).toBeHidden();
  assert.equal((await queue()).questions.length, 0);

  await canvas.click({ button: "right", position: { x: 440, y: 300 } });
  await page.getByRole("button", { name: "Ask a question", exact: true }).click();
  await input.fill(questionText);
  page.once("dialog", dialog => dialog.dismiss());
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(input).toHaveValue(questionText);
  await input.press("Escape");
  await expect(composer).toBeHidden();
  await selectDropdown(topics, "default");
  await expect(topics).toContainText(topic.name);
  await page.getByRole("button", { name: "Resume unsaved question", exact: true }).click();
  await expect(input).toHaveValue(questionText);
  await expect(composer).toContainText("Learning pass");
  await page.route("**/queued-questions", async route => {
    if (route.request().method() === "POST") await route.fulfill({ status: 500, contentType: "application/json", body: '{"error":"Isolated save failure"}' });
    else await route.continue();
  });
  await page.getByRole("button", { name: "Save question", exact: true }).click();
  await expect(composer.getByRole("alert")).toContainText("Question not confirmed saved");
  await expect(input).toHaveValue(questionText);
  assert.equal((await queue()).questions.length, 0);
  await page.screenshot({ path: join(values.out, "save-failure-retains-text.png") });
  await page.unroute("**/queued-questions");
  // A committed save with a lost response must also be safely retryable.
  let interrupted = false;
  await page.route("**/queued-questions", async route => {
    if (route.request().method() === "POST" && !interrupted) {
      interrupted = true; await route.fetch(); await route.abort("failed");
    } else await route.continue();
  });
  await page.getByRole("button", { name: "Save question", exact: true }).click();
  await expect(composer.getByRole("alert")).toContainText("Question not confirmed saved");
  assert.equal((await queue()).questions.length, 1);
  await page.getByRole("button", { name: "Save question", exact: true }).click();
  await expect(composer).toBeHidden();
  await page.unroute("**/queued-questions");
  assert.equal((await queue()).questions.length, 1);
  const first = (await queue()).questions[0];
  assert.equal(first.anchor.elementId, "host");
  assert.equal(first.topicId, topic.topicId);
  const marker = page.locator(`[data-question-id="${first.id}"]`);
  await expect(marker).toBeVisible();
  await expect(marker).toHaveText("?");
  await page.getByRole("button", { name: "Close questions", exact: true }).click();
  await expect(page.getByRole("complementary", { name: "Queued question", exact: true })).toBeHidden();
  await marker.dblclick();
  const detail = page.getByRole("complementary", { name: "Queued question", exact: true });
  await expect(detail).toContainText(questionText);
  await page.getByRole("button", { name: "Collapse question", exact: true }).click();
  await expect(marker).toBeFocused();
  await marker.press("Enter");
  await expect(detail).toContainText(questionText);
  await page.getByRole("button", { name: "Collapse question", exact: true }).click();

  await canvas.click({ button: "right", position: { x: 1000, y: 550 } });
  await expect(page.locator(".context-menu [data-testid=selectAll]")).toBeVisible();
  await expect(page.locator(".context-menu [data-testid=copy]")).toHaveCount(0);
  await page.getByRole("button", { name: "Ask a question", exact: true }).click();
  await input.fill("How does this whole path behave?");
  await input.press("Control+Enter");
  await expect(composer).toBeHidden();
  const second = (await queue()).questions[1];
  assert.equal(second.anchor.elementId, null, "A background click must not attach to an old selection.");
  assert.equal(second.anchor.x, 1000);
  const afterQuestions = JSON.parse(await readFile(options.stateFile, "utf8"));
  assert.deepEqual(afterQuestions.topics, savedBefore.topics);
  assert.deepEqual(afterQuestions.guides, savedBefore.guides);
  assert.deepEqual(afterQuestions.projects, savedBefore.projects);
  assert.equal(edits.length, 0, "Question capture and view overlays must never edit the drawing.");
  const questionInteractionEdits = edits.length;
  await page.getByRole("button", { name: "Questions", exact: true }).click();
  const panel = page.getByRole("complementary", { name: "Questions", exact: true });
  await expect(panel).toBeFocused();
  await expect(panel.locator(".queued-question-list > li")).toHaveCount(2);
  await page.screenshot({ path: join(values.out, "questions-list.png") });
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(page.getByRole("button", { name: "Questions", exact: true })).toBeFocused();

  const peer = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  peer.on("pageerror", error => errors.push(error.message));
  await peer.goto(owned.info.url);
  await expect(peer.getByRole("combobox", { name: "Discussion topic" })).toBeEnabled();
  await peer.getByRole("button", { name: "Questions", exact: true }).click();
  await expect(peer.locator(".queued-question-list > li")).toHaveCount(2);
  const peerInput = { id: "peer-question", topicId: other.defaultTopicId, projectId: other.projectId, text: "A peer's question in another project",
    anchor: { elementId: "host", x: 560, y: 240 } };
  await post("queued-questions", peerInput);
  await expect(peer.locator(".queued-question-list > li")).toHaveCount(3);
  await page.getByRole("button", { name: "Questions", exact: true }).click();
  await expect(panel.locator(".queued-question-list > li")).toHaveCount(3);
  await panel.getByRole("button").filter({ hasText: peerInput.text }).click();
  await expect(projects).toContainText(other.name);
  await expect(page.locator(".version")).toHaveAttribute("title", owned.topics.state(other.defaultTopicId).versionId);
  await expect(page.locator(`[data-question-id="${first.id}"]`)).toHaveCount(0);
  await expect(detail).toContainText(peerInput.text);
  await panel.getByRole("button").filter({ hasText: questionText }).click();
  await expect(topics).toContainText(topic.name);
  await expect(marker).toBeVisible();
  await expect(detail).toContainText(questionText);
  await page.getByRole("button", { name: "Close questions", exact: true }).click();
  await page.getByRole("button", { name: "Collapse question", exact: true }).click();

  const beforeDrag = await marker.boundingBox();
  await page.keyboard.press("v");
  await page.mouse.move(beforeDrag.x - 132, beforeDrag.y + 72);
  await page.mouse.down(); await page.mouse.move(beforeDrag.x - 52, beforeDrag.y + 112, { steps: 8 }); await page.mouse.up();
  await expect.poll(() => owned.topics.state(topic.topicId).scene.elements.find(element => element.id === "host").x).toBe(400);
  await expect(topics).toBeEnabled();
  await page.keyboard.press("Control+z");
  await expect.poll(() => owned.topics.state(topic.topicId).scene.elements.find(element => element.id === "host").x).toBe(320);
  assert.deepEqual(owned.topics.get(topic.topicId).board.read({ target: added.versionId }).scene, added.scene,
    "Question UI must leave native undo usable and the original seal immutable.");
  const markerBefore = await marker.boundingBox();
  await expect(topics).toBeEnabled();
  const moved = await post("edit", { topicId: topic.topicId, expectedVersionId: owned.topics.state(topic.topicId).versionId,
    operations: [{ op: "update", id: "host", set: { x: 520, y: 340 } }] });
  await expect(page.locator(".version")).toHaveAttribute("title", moved.versionId);
  await expect.poll(async () => Math.round((await marker.boundingBox()).x - markerBefore.x)).toBe(200);
  await post("edit", { topicId: topic.topicId, expectedVersionId: moved.versionId, operations: [{ op: "remove", id: "host" }] });
  await marker.dblclick();
  await expect(detail).toContainText("linked element was removed");
  assert.equal((await queue()).questions.length, 3);
  await page.getByRole("button", { name: "Collapse question", exact: true }).click();
  // Keyboard creation at a canvas position works even with no remaining element.
  await page.locator(".excalidraw").focus();
  await page.keyboard.press("Shift+F10");
  await expect(input).toBeFocused();
  await input.fill("Keyboard draft");
  await page.getByRole("button", { name: "Keep draft", exact: true }).click();
  await page.getByRole("button", { name: "Questions", exact: true }).click();
  await page.getByRole("button", { name: "Resume unsaved question", exact: true }).click();
  page.once("dialog", dialog => dialog.accept());
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(composer).toBeHidden();
  await page.setViewportSize({ width: 620, height: 850 });
  await expect(page.getByRole("button", { name: "Questions", exact: true })).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 1000 });
  const cli = fileURLToPath(new URL("./whiteboard.mjs", import.meta.url));
  const listed = await promisify(execFile)(process.execPath, [cli, "queued-questions", "--url", owned.info.url, "--project", other.projectId]);
  assert.deepEqual(JSON.parse(listed.stdout).questions.map(question => question.id), ["peer-question"]);
  const expectedQueue = await queue(), expectedState = JSON.parse(await readFile(options.stateFile, "utf8"));
  await peer.close();
  await page.close();
  await page.video().saveAs(join(values.out, "question-workflow.webm"));
  const port = new URL(owned.info.url).port;
  await owned.close();
  owned = await startWhiteboard({ ...options, port: Number(port) });
  assert.deepEqual(await queue(), expectedQueue);
  assert.deepEqual(JSON.parse(await readFile(options.stateFile, "utf8")), expectedState);
  const restored = await browser.newPage();
  await restored.goto(owned.info.url);
  await expect(restored.getByRole("combobox", { name: "Discussion topic" })).toBeEnabled();
  await restored.getByRole("button", { name: "Questions", exact: true }).click();
  await expect(restored.locator(".queued-question-list > li")).toHaveCount(3);
  await restored.close();
  assert.deepEqual(errors, []);
  await writeFile(join(values.out, "queued-questions-proof.json"), JSON.stringify({
    passed: true, questions: expectedQueue.questions.length, nativeMenuActionsPreserved: true,
    drawingEditsFromQuestionInteractions: questionInteractionEdits, nativeDragAndUndoEdits: edits.length - questionInteractionEdits,
    checks: ["element/background context", "cancel and unsaved draft recovery", "focus and keyboard", "failed and ambiguous saves", "native drag and undo",
      "collapsed marker and double-click", "all-project list and navigation", "peer events", "anchor movement/removal",
      "stable project/topic identity", "read CLI", "same-port disk restart", "unchanged drawing/seals/guide revisions"],
  }, null, 2));
  console.log("Queued questions browser proof passed: native menus, capture/dismissal/focus, safe failed-save retry, markers, cross-project queue, peers, anchors, CLI and restart.");
} finally {
  await context.close(); await browser.close(); await owned.close(); await rm(directory, { recursive: true, force: true });
}
