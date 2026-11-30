import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { chromium, expect } from "@playwright/test";
import { startWhiteboard } from "../server.mjs";
import { flowElements, selectDropdown } from "./example.mjs";

const { values } = parseArgs({ options: { out: { type: "string" } } });
if (values.out) await mkdir(values.out, { recursive: true });
const owned = await startWhiteboard({
  assetsRoot: fileURLToPath(new URL("../dist-toolbar/", import.meta.url)),
  initialTopics: [{ topicId: "default", name: "Main", scene: { elements: flowElements() } }],
});
let browser;
try {
  const second = owned.topics.create({ name: "Another topic" });
  const guide = owned.guides.read("default", owned.board.state().scene);
  owned.guides.update("default", {
    expectedRevision: guide.revision,
    questions: [{ id: "route", label: "Which route?", answer: "The existing route.", elementIds: ["node-1"] }],
  }, owned.board.state().scene);
  const before = owned.topics.exportState();
  browser = await chromium.launch({ headless: true,
    ...(process.platform === "win32" ? { channel: process.env.WHITEBOARD_BROWSER_CHANNEL ?? "msedge" } : {}) });
  const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
  const errors = [], edits = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("request", request => { if (new URL(request.url()).pathname === "/edit") edits.push(request.postData()); });
  await page.goto(owned.info.url);
  const topics = page.getByRole("combobox", { name: "Discussion topic" });
  const minimize = page.getByRole("button", { name: "Minimize drawing toolbar", exact: true });
  const expand = page.getByRole("button", { name: "Expand drawing toolbar", exact: true });
  const lock = page.getByTestId("toolbar-lock");
  await expect(topics).toBeEnabled();
  await expect(minimize).toBeVisible();
  const leftOfLock = async button => {
    const a = await button.boundingBox();
    const b = await lock.locator("..").boundingBox();
    assert.ok(a && b && a.x + a.width <= b.x + 1 && Math.abs(a.y + a.height / 2 - b.y - b.height / 2) <= 2,
      `Toolbar toggle must be directly left of the lock: ${JSON.stringify({ a, b })}`);
  };
  await leftOfLock(minimize);
  await page.getByRole("radio", { name: "Arrow", exact: true }).locator("..").click();
  await lock.locator("..").click();
  await expect(lock).toBeChecked();
  const scale = await page.getByRole("button", { name: "Reset zoom", exact: true }).innerText();
  const headerHeight = await page.locator(".whiteboard > header").evaluate(element => element.getBoundingClientRect().height);
  const expandedWidth = await page.locator(".App-toolbar").first().evaluate(element => element.getBoundingClientRect().width);
  await minimize.click();
  await expect(expand).toBeVisible();
  await expect(expand).toBeFocused();
  await expect(expand).toHaveAttribute("aria-expanded", "false");
  await leftOfLock(expand);
  await expect(page.getByRole("radio", { name: "Arrow", exact: true })).toBeHidden();
  await expect(page.getByRole("radio", { name: "Arrow", exact: true, includeHidden: true })).toBeChecked();
  await expect(lock).toBeChecked();
  const collapsedWidth = await page.locator(".App-toolbar").first().evaluate(element => element.getBoundingClientRect().width);
  assert.ok(collapsedWidth < expandedWidth / 2);
  await page.keyboard.press("Tab");
  await expect(lock).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(expand).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(minimize).toBeVisible();
  await expect(minimize).toBeFocused();
  await expect(page.getByRole("radio", { name: "Arrow", exact: true })).toBeChecked();
  await minimize.click();
  await page.keyboard.press("Space");
  await expect(minimize).toBeVisible();
  await expect(page.getByRole("button", { name: "Reset zoom", exact: true })).toHaveText(scale);
  assert.equal(await page.locator(".whiteboard > header").evaluate(element => element.getBoundingClientRect().height), headerHeight);
  await minimize.click();
  const dimensions = [];
  for (const width of [619, 360, 1400]) {
    await page.setViewportSize({ width, height: 1000 });
    await expect(expand).toBeVisible();
    await expand.click();
    await expect(minimize).toBeVisible();
    await expect(page.locator(".App-toolbar--mobile")).toHaveCount(width < 730 ? 1 : 0);
    await leftOfLock(minimize);
    await expect(page.getByRole("radio", { name: "Arrow", exact: true })).toBeChecked();
    if (values.out) await page.screenshot({ path: join(values.out, `expanded-${width}.png`) });
    await minimize.click();
    await expect(expand).toBeVisible();
    await leftOfLock(expand);
    await expect(lock).toBeChecked();
    await expect(page.getByRole("radio", { name: "Arrow", exact: true })).toBeHidden();
    const a = await expand.boundingBox(), b = await lock.locator("..").boundingBox();
    assert.ok(a.x >= 0 && b.x + b.width <= width + 1);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    if (values.out) await page.screenshot({ path: join(values.out, `collapsed-${width}.png`) });
    dimensions.push({ width, collapsedControlWidth: b.x + b.width - a.x });
  }
  await selectDropdown(topics, second.topicId);
  await expect(page.locator(".version")).toHaveAttribute("title", owned.topics.state(second.topicId).versionId);
  await expect(expand).toBeVisible();
  await selectDropdown(topics, "default");
  await expect(page.locator(".version")).toHaveAttribute("title", owned.topics.state().versionId);
  await expect(expand).toBeVisible();
  await expand.click();
  await expect(minimize).toBeVisible();
  const question = page.getByRole("combobox", { name: "Question", exact: true });
  await question.selectOption("route");
  await expect(minimize).toBeHidden();
  await question.selectOption("");
  await expect(minimize).toBeVisible();
  assert.equal(await minimize.count(), 1);
  assert.deepEqual(owned.topics.exportState(), before);
  assert.deepEqual(edits, []);
  assert.deepEqual(errors, []);
  if (values.out) await writeFile(join(values.out, "toolbar-proof.json"), JSON.stringify({
    leftOfLock: true, keyboardToggleAndFocus: true, responsiveLayouts: dimensions,
    collapseSurvivesResizeAndTopicSwitch: true, activeToolAndLockPreserved: true,
    questionViewRestoresOneToggle: true,
    zoomAndHeaderHeightUnchanged: true, noSceneEditsOrPageErrors: true,
  }, null, 2));
  console.log("Drawing toolbar: left-of-lock placement, minimize/expand, keyboard/focus, three widths, topic switching, active tool, lock, zoom and untouched drawings passed.");
} finally {
  await browser?.close();
  await owned.close();
}
