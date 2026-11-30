import assert from "node:assert/strict";
import { readFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { chromium, expect } from "@playwright/test";
import { startWhiteboard } from "../server.mjs";
import { flowElements, selectDropdown } from "./example.mjs";

const { values } = parseArgs({ options: { out: { type: "string" } } });
if (values.out) await mkdir(values.out, { recursive: true });
const owned = await startWhiteboard({ assetsRoot: fileURLToPath(new URL("../dist-test/", import.meta.url)) });
const browser = await chromium.launch({ headless: true,
  ...(process.platform === "win32" ? { channel: process.env.WHITEBOARD_BROWSER_CHANNEL ?? "msedge" } : {}) });
try {
  const topic = owned.topics.create({ name: "Entry points" });
  const other = owned.topics.create({ name: "Another topic" });
  const board = owned.topics.get(topic.topicId).board;
  for (const id of [topic.topicId, other.topicId]) {
    const target = owned.topics.get(id).board;
    const edit = target.edit({ expectedVersionId: target.state().versionId,
      operations: flowElements().map((element) => ({ op: "add", element })) });
    target.seal({ expectedVersionId: edit.versionId });
  }
  const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
  const errors = [], edits = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => { if (new URL(request.url()).pathname === "/edit") edits.push(request.postData()); });
  const setQuestions = async (input) => {
    const response = await fetch(new URL("/questions", owned.info.url), { method: "POST",
      headers: { "Content-Type": "application/json", "x-whiteboard-instance": owned.info.instanceId },
      body: JSON.stringify({ topicId: topic.topicId, ...input }) });
    const result = await response.json();
    assert.equal(response.status, 200, result.error);
    return result;
  };
  const initialGuide = owned.guides.read(topic.topicId, board.state().scene);
  const guide = await setQuestions({ expectedRevision: initialGuide.revision,
    paths: [{ id: "editor-route", elementIds: ["node-1", "arrow-1"] }],
    questions: [{ id: "two-windows", label: "What happens when two editor windows are open?",
      answer: "Both windows share one host.", pathIds: ["editor-route"] }] });
  await page.goto(owned.info.url);
  const topics = page.getByRole("combobox", { name: "Discussion topic" });
  const questions = page.getByRole("combobox", { name: "Question", exact: true });
  await expect(topics).toBeEnabled();
  await selectDropdown(topics, topic.topicId);
  await expect(questions).toBeEnabled();
  await expect(page.getByRole("status", { exact: true })).toBeEmpty();
  const before = board.state();
  const pixels = () => page.evaluate(() => {
    const source = document.querySelector("canvas.excalidraw__canvas.static");
    if (!(source instanceof HTMLCanvasElement)) throw new Error("Static diagram canvas missing.");
    const canvas = document.createElement("canvas");
    canvas.width = source.width; canvas.height = source.height;
    const context = canvas.getContext("2d");
    context.fillStyle = "#fff"; context.fillRect(0, 0, canvas.width, canvas.height); context.drawImage(source, 0, 0);
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    let dark = 0, blue = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (Math.max(data[i], data[i + 1], data[i + 2]) < 180) dark++;
      if (data[i + 2] > 120 && data[i] < 80 && data[i + 1] < 160) blue++;
    }
    const scale = source.width / source.getBoundingClientRect().width;
    const blueAt = (x, y) => {
      for (let py = Math.floor((y - 3) * scale); py < (y + 3) * scale; py++) {
        for (let px = Math.floor((x - 3) * scale); px < (x + 3) * scale; px++) {
          const i = (py * canvas.width + px) * 4;
          if (data[i + 2] > 120 && data[i] < 80 && data[i + 1] < 160) return true;
        }
      }
      return false;
    };
    return { dark, blue, originalCornersHighlighted: blueAt(80, 180) && blueAt(280, 280), secondNodeHighlighted: blueAt(390, 180) };
  });
  await expect.poll(async () => (await pixels()).dark).toBeGreaterThan(30);
  const initialPixels = await pixels();
  const initialZoom = await page.getByRole("button", { name: "Reset zoom", exact: true }).innerText();
  const initialCanvas = await page.locator("canvas.interactive").boundingBox();
  if (values.out) await page.screenshot({ path: join(values.out, "question-show-all.png") });
  await questions.focus();
  await questions.press("Home"); await questions.press("ArrowDown"); await questions.press("Enter");
  await expect(questions).toHaveValue("two-windows");
  const answer = page.getByRole("complementary", { name: "Answer", exact: true });
  await expect(answer).toContainText("Both windows share one host.");
  await expect.poll(async () => (await pixels()).blue).toBeGreaterThan(30);
  await expect(page.getByRole("button", { name: "Reset zoom", exact: true })).toHaveText(initialZoom);
  assert.equal((await pixels()).originalCornersHighlighted, true, "Selecting a question must not pan the highlighted shapes.");
  assert.deepEqual(await page.locator("canvas.interactive").boundingBox(), initialCanvas, "The answer panel must not resize the canvas.");
  const answerButton = page.getByRole("button", { name: "Answer", exact: true });
  await answerButton.click();
  await expect(answer).toBeHidden();
  await expect(questions).toHaveValue("two-windows");
  await answerButton.click();
  await expect(answer).toBeVisible();
  assert.equal((await pixels()).originalCornersHighlighted, true);
  assert.ok((await pixels()).dark < initialPixels.dark / 5, "Unrelated elements must actually dim.");
  const dynamicGuide = await setQuestions({ expectedRevision: guide.revision,
    paths: [{ id: "editor-route", elementIds: ["node-1", "arrow-1", "node-2"] }],
    questions: [{ id: "two-windows", label: "What happens when two editor windows are open?",
      answer: "Both windows share one editor host. This answer changed live.", pathIds: ["editor-route"] },
      { id: "follow-up", label: "Where does it continue?", answer: "The next node.", elementIds: ["node-3"] }] });
  await expect(answer).toContainText("This answer changed live.");
  await expect(questions.locator("option")).toHaveCount(3);
  assert.equal(owned.guides.read(topic.topicId, board.state().scene).revision, dynamicGuide.revision);
  await expect.poll(async () => (await pixels()).secondNodeHighlighted).toBe(true);
  await setQuestions({ expectedRevision: dynamicGuide.revision,
    paths: [{ id: "editor-route", elementIds: ["node-1", "arrow-1"] }] });
  await expect.poll(async () => (await pixels()).secondNodeHighlighted).toBe(false);
  await expect(page.getByRole("button", { name: "Reset zoom", exact: true })).toHaveText(initialZoom);
  await page.keyboard.press("Delete");
  await page.getByRole("button", { name: "Zoom out", exact: true }).click();
  assert.deepEqual(board.state(), before);
  assert.equal(edits.length, 0, "Highlighting and view controls must not submit edits.");
  if (values.out) await page.screenshot({ path: join(values.out, "question-focused.png") });

  await page.locator(".main-menu-trigger").click();
  const downloaded = page.waitForEvent("download");
  await page.getByText("Download explicit local copy", { exact: true }).click();
  const saved = JSON.parse(await readFile(await (await downloaded).path(), "utf8"));
  assert.equal(saved.elements.find((element) => element.id === "node-2").opacity, 100);
  assert.equal(saved.elements.find((element) => element.id === "node-1").strokeColor, "#1e1e1e");

  const peer = board.edit({ expectedVersionId: before.versionId, operations: [
    { op: "update", id: "node-2", set: { backgroundColor: "#fff5e5" } },
  ] });
  // Broadcast the peer's update through the same HTTP path used by agents.
  await fetch(new URL("/edit", owned.info.url), { method: "POST",
    headers: { "Content-Type": "application/json", "x-whiteboard-instance": owned.info.instanceId },
    body: JSON.stringify({ topicId: topic.topicId, expectedVersionId: peer.versionId, operations: [] }) });
  await expect(page.locator(".version")).toHaveAttribute("title", peer.versionId);
  await expect(questions).toHaveValue("two-windows");
  const zoomBeforeReset = await page.getByRole("button", { name: "Reset zoom", exact: true }).innerText();
  await questions.selectOption("");
  await expect(page.getByRole("button", { name: "Reset zoom", exact: true })).toHaveText(zoomBeforeReset);
  await expect(answer).toBeHidden();
  await expect(page.getByRole("button", { name: "Seal version", exact: true })).toBeVisible();
  assert.equal(board.state().scene.elements.find((element) => element.id === "node-2").backgroundColor, "#fff5e5");
  assert.equal(edits.length, 0, "Resetting the view must not publish the projected colors.");

  await page.getByRole("radio", { name: "Text", exact: true }).locator("..").click();
  await page.locator("canvas.interactive").click({ position: { x: 1200, y: 700 } });
  await expect(page.locator("textarea.excalidraw-wysiwyg")).toBeVisible();
  await page.locator("textarea.excalidraw-wysiwyg").fill("Still editable");
  await page.keyboard.press("Escape");
  await expect.poll(() => board.state().scene.elements.some((element) => element.text === "Still editable")).toBe(true);
  await expect(page.getByRole("button", { name: "Seal version", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Seal version", exact: true }).click();
  await expect(page.getByRole("status", { exact: true })).toBeEmpty();
  const finalVersion = board.state().versionId;
  await questions.selectOption("two-windows");
  await selectDropdown(topics, other.topicId);
  await expect(questions).toHaveValue("");
  await expect(questions).toBeDisabled();
  await expect(answer).toBeHidden();
  await selectDropdown(topics, topic.topicId);
  await expect(questions).toBeEnabled();
  await expect(questions).toHaveValue("");
  assert.equal(board.state().versionId, finalVersion);
  const proofDirectory = await mkdtemp(join(tmpdir(), "whiteboard-apply-proof-"));
  try {
    const snapshotFile = join(proofDirectory, "applied.png");
    const cli = fileURLToPath(new URL("./whiteboard.mjs", import.meta.url));
    const applied = await promisify(execFile)(process.execPath, [cli, "apply", "--url", owned.info.url,
      "--topic", other.topicId, "--json", JSON.stringify({ expectedVersionId: owned.topics.get(other.topicId).board.read().versionId,
        actions: [{ type: "rename", options: { id: "label-1", text: "One command" } }] }), "--out", snapshotFile]);
    const receipt = JSON.parse(applied.stdout);
    assert.equal(receipt.sealed, true);
    assert.equal(receipt.image.versionId, receipt.versionId);
    assert.equal(receipt.image.dataURL, undefined);
    assert.equal(receipt.image.path, snapshotFile);
    const png = await readFile(snapshotFile);
    assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
    assert.equal(owned.topics.get(other.topicId).board.read().versionId, receipt.versionId);
  } finally { await rm(proofDirectory, { recursive: true }); }
  assert.deepEqual(errors, []);
  console.log("Question view passed: unchanged camera, live answer/path updates without reload, view-only highlighting, original downloads, native editing, topic isolation, and one-command apply/seal/PNG proof.");
} finally {
  await browser.close();
  await owned.close();
}
