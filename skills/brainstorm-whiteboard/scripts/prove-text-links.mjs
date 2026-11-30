import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { chromium, expect } from "@playwright/test";
import { startWhiteboard } from "../server.mjs";
import { clickMoreAction, selectDropdown } from "./example.mjs";

const { values } = parseArgs({ options: { out: { type: "string" } } });
if (values.out) await mkdir(values.out, { recursive: true });
let target = "https://example.test/linked-source";
const owned = await startWhiteboard({
  assetsRoot: fileURLToPath(new URL("../dist-links/", import.meta.url)),
  initialTopics: [
    { topicId: "default", name: "Linked captions", scene: { elements: [
      { id: "caption", type: "text", x: 180, y: 240, width: 320, height: 25,
        text: "automationsView.ts", fontSize: 20, fontFamily: 2, lineHeight: 1.25, autoResize: false, link: target },
      { id: "multiline", type: "text", x: 600, y: 350, width: 260, height: 50, text: "Source file\nSecond line",
        fontSize: 20, fontFamily: 5, lineHeight: 1.25, textAlign: "center", angle: 0.2, autoResize: false, link: target + "?multiline" },
    ] } },
    { topicId: "other", name: "Unlinked topic" },
  ],
});
let browser;
try {
  target = owned.info.url + "health?linked-source";
  const linked = owned.board.edit({ expectedVersionId: owned.board.state().versionId, operations: [
    { op: "update", id: "caption", set: { link: target } },
    { op: "update", id: "multiline", set: { link: target + "&multiline" } },
  ] });
  owned.board.seal({ expectedVersionId: linked.versionId });
  const original = owned.topics.exportState();
  const guide = owned.guides.read("default", owned.board.state().scene);
  owned.guides.update("default", { expectedRevision: guide.revision,
    questions: [{ id: "source", label: "Which source?", answer: "The linked caption.", elementIds: ["caption"] }],
  }, owned.board.state().scene);
  browser = await chromium.launch({ headless: true,
    ...(process.platform === "win32" ? { channel: process.env.WHITEBOARD_BROWSER_CHANNEL ?? "msedge" } : {}) });
  const context = await browser.newContext({ viewport: { width: 1400, height: 1000 } });
  const page = await context.newPage();
  const errors = [], writes = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("request", request => { if (["/edit", "/seal"].includes(new URL(request.url()).pathname)) writes.push(request.postDataJSON()); });
  await page.goto(owned.info.url);
  const topics = page.getByRole("combobox", { name: "Discussion topic" });
  const caption = page.locator('.text-link[data-element-id="caption"]');
  const ready = async id => {
    await expect(topics).toBeEnabled();
    await expect(page.locator(".version")).toHaveAttribute("title", owned.topics.state(id).versionId);
    await page.evaluate(() => new Promise(requestAnimationFrame));
  };
  await ready("default");
  await expect(caption).toBeVisible();
  await expect(caption).toHaveAttribute("href", target);
  assert.equal(await caption.evaluate(element => getComputedStyle(element).textDecorationLine), "underline");
  assert.equal(await caption.evaluate(element => getComputedStyle(element).pointerEvents), "none");
  const bluePixels = await page.locator("canvas.excalidraw__canvas.static").evaluate(canvas => {
    const { data } = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
    let blue = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i + 2] > 140 && data[i] < 60 && data[i + 1] > 50 && data[i + 1] < 180 && data[i + 3] > 200) blue++;
    return blue;
  });
  assert.equal(bluePixels, 0, "The native canvas must not paint external-link arrow icons.");
  if (values.out) await page.screenshot({ path: join(values.out, "underlined-links.png") });
  const box = await caption.boundingBox();
  await page.mouse.click(box.x + 60, box.y + box.height / 2);
  assert.equal(context.pages().length, 1, "Plain clicks select text rather than navigate.");
  await page.keyboard.press("Control+k");
  const editor = page.locator(".excalidraw-hyperlinkContainer-input");
  await expect(editor).toHaveValue(target);
  await page.keyboard.press("Escape");
  await page.mouse.click(100, 550);
  await page.keyboard.down("Control");
  await expect(caption).toHaveCSS("pointer-events", "auto");
  const [destination] = await Promise.all([context.waitForEvent("page", { timeout: 5000 }),
    caption.click({ modifiers: ["Control"], timeout: 3000 })]);
  await destination.waitForURL(target);
  await destination.close();
  await page.keyboard.up("Control");
  await expect(caption).toHaveCSS("pointer-events", "none");
  await caption.focus();
  const keyboardOpened = context.waitForEvent("page");
  await page.keyboard.press("Enter");
  const keyboardDestination = await keyboardOpened;
  await keyboardDestination.waitForURL(target); await keyboardDestination.close();
  const beforeZoom = await caption.boundingBox();
  await page.getByRole("button", { name: "Zoom out", exact: true }).click();
  const afterZoom = await caption.boundingBox();
  assert.ok(afterZoom.width < beforeZoom.width);
  const beforePan = await caption.boundingBox();
  await page.mouse.move(1000, 650); await page.mouse.down({ button: "middle" });
  await page.mouse.move(1030, 675, { steps: 6 }); await page.mouse.up({ button: "middle" });
  await expect.poll(async () => Math.round((await caption.boundingBox()).x - beforePan.x)).toBe(30);
  const question = page.getByRole("combobox", { name: "Question", exact: true });
  await question.selectOption("source");
  await expect(caption).toBeVisible();
  assert.ok(Number(await page.locator('.text-link[data-element-id="multiline"]').evaluate(element => getComputedStyle(element).opacity)) < 0.25);
  await question.selectOption("");
  await selectDropdown(topics, "other"); await ready("other");
  await expect(caption).toHaveCount(0);
  await selectDropdown(topics, "default"); await ready("default");
  await expect(caption).toBeVisible();
  assert.deepEqual(writes, [], "Viewing, selecting, link editing without changes, navigation and question focus must not write content.");
  assert.deepEqual(owned.topics.exportState(), original);

  await page.getByRole("button", { name: "Reset zoom", exact: true }).click();
  const moveBox = await caption.boundingBox();
  await page.mouse.move(moveBox.x + 60, moveBox.y + moveBox.height / 2);
  await page.mouse.down(); await page.mouse.move(moveBox.x + 105, moveBox.y + moveBox.height / 2 + 20, { steps: 10 }); await page.mouse.up();
  await expect.poll(() => owned.board.state().scene.elements.find(element => element.id === "caption").x).not.toBe(180);
  await ready("default");
  assert.equal(owned.board.state().scene.elements.find(element => element.id === "caption").link, target);
  await page.keyboard.press("Control+k");
  await expect(editor).toHaveValue(target);
  await editor.fill(target + "?edited");
  await page.keyboard.press("Enter");
  await expect.poll(() => owned.board.state().scene.elements.find(element => element.id === "caption").link).toBe(target + "?edited");
  await page.mouse.click(100, 550);
  await expect(caption).toHaveAttribute("href", target + "?edited");
  const current = owned.board.state();
  const download = page.waitForEvent("download");
  await page.getByTestId("main-menu-trigger").click();
  await page.getByRole("button", { name: "Download explicit local copy", exact: true }).click();
  const exported = JSON.parse(await readFile(await (await download).path(), "utf8"));
  assert.equal(exported.elements.find(element => element.id === "caption").link, target + "?edited");
  assert.deepEqual(owned.board.state(), current);
  await page.keyboard.press("Escape");
  const selectedBox = await caption.boundingBox();
  await page.mouse.click(selectedBox.x + 45, selectedBox.y + selectedBox.height / 2);
  await page.keyboard.press("Control+k");
  await expect(editor).toHaveValue(target + "?edited");
  await editor.fill("");
  await page.keyboard.press("Enter");
  await expect.poll(() => owned.board.state().scene.elements.find(element => element.id === "caption").link).toBe(null);
  await expect(caption).toHaveCount(0);
  await ready("default");
  page.once("dialog", dialog => dialog.accept());
  await clickMoreAction(page, "Reset to latest sealed");
  await expect.poll(() => owned.board.state().scene.elements.find(element => element.id === "caption").link).toBe(target);
  await ready("default");
  await expect(caption).toHaveAttribute("href", target);
  const reset = owned.board.state();
  await clickMoreAction(page, "Fit diagram");
  await ready("default");
  assert.deepEqual(owned.board.state(), reset);
  assert.deepEqual(errors, []);
  if (values.out) await writeFile(join(values.out, "proof.json"), JSON.stringify({
    underlinedText: true, noCanvasLinkIcons: true, ctrlClickExactURL: true, keyboardNavigation: true,
    plainClickEdits: true, nativeLinkEditorPreserved: true, movementPreservesLinks: true,
    questionFocusZoomAndPan: true, topicIsolation: true, originalSceneUnchangedByViewing: true,
    nativeLinkRemovalAndReset: true,
    explicitDownloadsKeepLinks: true, pageErrors: errors,
  }, null, 2));
  console.log("Text links: underlines, no arrow icons, Ctrl-click, keyboard access, native link edits, drafts, zoom, questions and downloads passed.");
} finally {
  await browser?.close();
  await owned.close();
}
