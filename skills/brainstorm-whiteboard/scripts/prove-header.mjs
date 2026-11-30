import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { chromium, expect } from "@playwright/test";
import { startWhiteboard } from "../server.mjs";
import { selectDropdown } from "./example.mjs";

const { values } = parseArgs({ options: { out: { type: "string" } } });
if (values.out) await mkdir(values.out, { recursive: true });
const owned = await startWhiteboard({ assetsRoot: fileURLToPath(new URL("../dist-header/", import.meta.url)) });
const project = owned.topics.createProject({
  name: "Automations on unattended agent hosts",
  goal: "Prevent an agent host from idling out while it owns enabled, pending scheduled work.",
});
const topicId = project.defaultTopicId;
const board = owned.topics.get(topicId).board;
const edit = board.edit({ expectedVersionId: board.state().versionId, operations: [
  { op: "add", element: { id: "work-order", type: "text", x: 80, y: 220, width: 400, height: 25,
    text: "Work order draft", fontSize: 20, fontFamily: 2, lineHeight: 1.25, autoResize: false } },
] });
board.seal({ expectedVersionId: edit.versionId });
const guide = owned.guides.read(topicId, board.state().scene);
owned.guides.update(topicId, { expectedRevision: guide.revision,
  questions: [{ id: "long-question", label: "What keeps the host running without a connected client?", answer: "Pending scheduled work.", elementIds: ["work-order"] }],
}, board.state().scene);
let browser, release;
try {
  browser = await chromium.launch({ headless: true,
    ...(process.platform === "win32" ? { channel: process.env.WHITEBOARD_BROWSER_CHANNEL ?? "msedge" } : {}) });
  const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(owned.info.url);
  const projects = page.getByRole("combobox", { name: "Project", exact: true });
  const topics = page.getByRole("combobox", { name: "Discussion topic" });
  await expect(projects).toBeEnabled();
  await page.evaluate(() => new Promise(requestAnimationFrame));
  await selectDropdown(projects, project.projectId);
  await expect(page.locator(".version")).toHaveAttribute("title", edit.versionId);
  await expect(topics).toBeEnabled();
  await page.evaluate(() => new Promise(requestAnimationFrame));
  const layout = () => page.evaluate(() => {
    const header = document.querySelector(".whiteboard > header").getBoundingClientRect();
    const more = document.querySelector(".more-menu > summary").getBoundingClientRect();
    const canvas = document.querySelector("canvas.interactive").getBoundingClientRect();
    const buttons = [...document.querySelectorAll(".whiteboard > header button, .more-menu > summary")]
      .filter(element => element.getClientRects().length && getComputedStyle(element).visibility !== "hidden" && !element.closest(".more-actions,.reorder-popup"))
      .map(element => ({ name: element.textContent, y: element.getBoundingClientRect().y }));
    return { headerHeight: header.height, canvasTop: canvas.top, moreTop: more.top, buttons };
  });
  const widths = [1400, 1150, 1050, 950, 850, 750, 619, 480, 360];
  const sealedLayouts = new Map();
  for (const width of widths) {
    await page.setViewportSize({ width, height: 1000 });
    await page.evaluate(() => new Promise(requestAnimationFrame));
    sealedLayouts.set(width, await layout());
  }
  await page.setViewportSize({ width: 1400, height: 1000 });
  const canvas = await page.locator("canvas.interactive").boundingBox();
  await page.mouse.dblclick(canvas.x + 200, canvas.y + 232);
  const text = page.locator("textarea.excalidraw-wysiwyg");
  if (!await text.isVisible()) await page.keyboard.press("Enter");
  await expect(text).toBeVisible();
  let intercepted = false;
  const gate = new Promise(done => { release = done; });
  await page.route("**/edit", async route => { intercepted = true; await gate; await route.continue(); });
  await text.fill("Work order typing must not move the board.");
  await expect.poll(() => intercepted).toBe(true);
  await expect(page.locator(".board-status .status-spinner")).toBeVisible();
  await expect(page.locator(".board-status")).toHaveText("Sending edits...");
  assert.equal(await page.locator(".board-status .status-text").evaluate(element => element.getBoundingClientRect().width), 1);
  const pendingLayouts = new Map();
  for (const width of widths) {
    await page.setViewportSize({ width, height: 1000 });
    await page.evaluate(() => new Promise(requestAnimationFrame));
    pendingLayouts.set(width, await layout());
  }
  if (values.out) {
    await page.setViewportSize({ width: 950, height: 1000 });
    await page.screenshot({ path: join(values.out, "saving.png") });
  }
  release();
  await expect.poll(() => board.state().scene.elements.find(element => element.id === "work-order").originalText)
    .toBe("Work order typing must not move the board.");
  await expect(page.locator(".board-status")).toBeEmpty();
  const draftLayouts = new Map();
  for (const width of widths) {
    await page.setViewportSize({ width, height: 1000 });
    await page.evaluate(() => new Promise(requestAnimationFrame));
    draftLayouts.set(width, await layout());
  }
  if (values.out) await writeFile(join(values.out, "measurements.json"), JSON.stringify({
    sealed: [...sealedLayouts], saving: [...pendingLayouts], draft: [...draftLayouts],
  }, null, 2));
  for (const width of widths) {
    const sealed = sealedLayouts.get(width), saving = pendingLayouts.get(width), draft = draftLayouts.get(width);
    assert.equal(saving.headerHeight, sealed.headerHeight, `Saving must not change header height at ${width}px.`);
    assert.equal(draft.headerHeight, sealed.headerHeight, `Seal appearance must not change header height at ${width}px.`);
    assert.equal(saving.canvasTop, sealed.canvasTop, `Saving must not move the canvas at ${width}px.`);
    assert.equal(saving.moreTop, sealed.moreTop, `Saving must not push More onto a new row at ${width}px.`);
    for (const button of sealed.buttons) {
      assert.equal(saving.buttons.find(item => item.name === button.name)?.y, button.y, `Saving moved ${button.name} at ${width}px.`);
    }
  }
  await page.setViewportSize({ width: 950, height: 1000 });
  const beforeTyping = await layout();
  await text.press("End");
  await page.evaluate(() => {
    window.headerTypingSamples = [];
    window.recordHeaderTyping = true;
    const record = () => {
      if (!window.recordHeaderTyping) return;
      window.headerTypingSamples.push({
        headerHeight: document.querySelector(".whiteboard > header").getBoundingClientRect().height,
        moreTop: document.querySelector(".more-menu > summary").getBoundingClientRect().top,
        canvasTop: document.querySelector("canvas.interactive").getBoundingClientRect().top,
      });
      requestAnimationFrame(record);
    };
    record();
  });
  await text.pressSequentially(" Repeated saves stay steady.", { delay: 120 });
  await expect.poll(() => board.state().scene.elements.find(element => element.id === "work-order").originalText)
    .toContain("Repeated saves stay steady.");
  await expect(page.locator(".board-status")).toBeEmpty();
  const samples = await page.evaluate(() => { window.recordHeaderTyping = false; return window.headerTypingSamples; });
  assert.ok(samples.length > 10, "Sample actual typing across save transitions.");
  for (const sample of samples) {
    assert.equal(sample.headerHeight, beforeTyping.headerHeight);
    assert.equal(sample.moreTop, beforeTyping.moreTop);
    assert.equal(sample.canvasTop, beforeTyping.canvasTop);
  }
  await page.keyboard.press("Escape");
  await page.unroute("**/edit");
  const more = page.locator(".more-menu > summary");
  const seal = page.getByRole("button", { name: "Seal version", exact: true });
  await page.setViewportSize({ width: 1400, height: 1000 });
  await expect(seal).toBeVisible();
  const sealBounds = await seal.boundingBox(), moreBounds = await more.boundingBox();
  assert.ok(sealBounds.x + sealBounds.width <= moreBounds.x && Math.abs(sealBounds.y - moreBounds.y) <= 2);
  await seal.focus();
  await page.setViewportSize({ width: 619, height: 1000 });
  await expect(more).toBeFocused();
  await expect(seal).toBeHidden();
  const beforeMenu = await layout();
  await more.click();
  await expect(seal).toBeVisible();
  assert.equal((await layout()).headerHeight, beforeMenu.headerHeight);
  const menu = await page.locator(".more-actions").boundingBox();
  assert.ok(menu.x >= 0 && menu.x + menu.width <= 619);
  if (values.out) await page.screenshot({ path: join(values.out, "seal-in-more.png") });
  await seal.focus();
  await page.setViewportSize({ width: 1400, height: 1000 });
  await expect(more).toBeFocused();
  await expect(seal).toBeVisible();
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 619, height: 1000 });
  await more.click();
  await expect(seal).toBeVisible();
  await seal.click();
  await expect(more).toBeFocused();
  await expect(seal).toBeHidden();
  await expect.poll(() => board.state().hasUnsealedChanges).toBe(false);
  assert.equal((await layout()).headerHeight, beforeMenu.headerHeight);
  await page.setViewportSize({ width: 1400, height: 1000 });
  const peerDraft = board.edit({ expectedVersionId: board.state().versionId,
    operations: [{ op: "update", id: "work-order", set: { strokeColor: "#1971c2" } }] });
  const response = await fetch(new URL("seal", owned.info.url), { method: "POST",
    headers: { "Content-Type": "application/json", "x-whiteboard-instance": owned.info.instanceId },
    body: JSON.stringify({ topicId, expectedVersionId: peerDraft.versionId }) });
  assert.equal(response.status, 200);
  await expect(page.locator(".board-status")).toBeEmpty();
  assert.deepEqual(errors, []);
  console.log("Header: real typing keeps header/canvas/button positions stable across nine widths. Seal overflows into More with focus and save behavior preserved.");
} finally {
  release?.();
  await browser?.close();
  await owned.close();
}
