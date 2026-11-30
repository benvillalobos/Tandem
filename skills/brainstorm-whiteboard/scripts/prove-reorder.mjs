import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { chromium, expect } from "@playwright/test";
import { startWhiteboard } from "../server.mjs";
import { createTopics } from "../shared/topics.mjs";
import { dropdownItems, flowElements, selectDropdown } from "./example.mjs";

const { values } = parseArgs({ options: { out: { type: "string" } } });
if (values.out) await mkdir(values.out, { recursive: true });
const directory = await mkdtemp(join(tmpdir(), "whiteboard-reorder-"));
const options = { assetsRoot: fileURLToPath(new URL("../dist-reorder/", import.meta.url)),
  stateFile: join(directory, "board.json") };
const seed = createTopics([
    { topicId: "default", name: "Main", scene: { elements: flowElements() } },
    { topicId: "architecture", name: "Agent host lifecycle", scene: { elements: flowElements() } },
    { topicId: "plan", name: "Proposed order of work" },
  ]);
await writeFile(options.stateFile, JSON.stringify({
  format: 2, projects: seed.listProjects().projects, topics: seed.exportState(), guides: [],
}));
let owned = await startWhiteboard(options), browser;
try {
  const post = async (path, body) => {
    const response = await fetch(new URL(path, owned.info.url), {
      method: "POST", headers: { "Content-Type": "application/json", "x-whiteboard-instance": owned.info.instanceId },
      body: JSON.stringify(body),
    });
    const result = await response.json();
    assert.ok(response.ok, result.error);
    return result;
  };
  const first = await post("projects", { name: "Automations on unattended agent hosts", goal: "Keep scheduled work running." });
  const second = await post("projects", { name: "Another project", goal: "Preserve project ownership." });
  await post("edit", { topicId: "architecture", expectedVersionId: owned.topics.state("architecture").versionId,
    operations: [{ op: "update", id: "label-1", set: { text: "Keep this draft" } }] });
  const original = JSON.parse(await readFile(options.stateFile, "utf8"));
  const topicOrder = () => owned.topics.list("default-project").topics.map(topic => topic.topicId);
  const projectOrder = () => owned.topics.listProjects().projects.map(project => project.projectId);
  browser = await chromium.launch({ headless: true,
    ...(process.platform === "win32" ? { channel: process.env.WHITEBOARD_BROWSER_CHANNEL ?? "msedge" } : {}) });
  const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
  const peer = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
  const errors = [], writes = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("request", request => {
    if (["/edit", "/seal"].includes(new URL(request.url()).pathname)) writes.push(request.url());
  });
  const ready = async (page, id = "default") => {
    await expect(page.getByRole("combobox", { name: "Discussion topic" })).toHaveAttribute("data-value", id);
    await expect(page.locator(".version")).toHaveAttribute("title", owned.topics.state(id).versionId);
    await expect(page.getByRole("combobox", { name: "Project", exact: true })).toBeEnabled();
    await page.evaluate(() => new Promise(requestAnimationFrame));
  };
  await page.goto(owned.info.url); await ready(page);
  await peer.goto(owned.info.url); await ready(peer);
  const topics = page.getByRole("combobox", { name: "Discussion topic" });
  const projects = page.getByRole("combobox", { name: "Project", exact: true });
  const popup = label => page.getByRole("dialog", { name: `${label} choices`, exact: true });
  const visibleOrder = selector => dropdownItems(selector).evaluateAll(items => items.map(item => item.dataset.value));
  await selectDropdown(topics, "architecture"); await ready(page, "architecture");
  await page.getByRole("button", { name: "Zoom out", exact: true }).click();
  const zoom = await page.getByRole("button", { name: "Reset zoom", exact: true }).innerText();
  const draft = owned.topics.state("architecture");
  const headerHeight = await page.locator(".whiteboard > header").evaluate(element => element.getBoundingClientRect().height);

  await topics.click();
  const lifecycleHandle = popup("Discussion topic").getByRole("button", { name: "Reorder Agent host lifecycle", exact: true });
  const handleBounds = await lifecycleHandle.boundingBox();
  const mainBounds = await popup("Discussion topic").locator('[data-item-id="default"]').boundingBox();
  await page.evaluate(() => {
    window.nativeReorderDrags = 0;
    document.addEventListener("dragstart", () => window.nativeReorderDrags++);
  });
  await page.mouse.move(handleBounds.x + handleBounds.width / 2, handleBounds.y + handleBounds.height / 2);
  await page.mouse.down();
  await page.mouse.move(mainBounds.x + 80, mainBounds.y + 3, { steps: 12 });
  if (values.out) await page.screenshot({ path: join(values.out, "drag-feedback.png") });
  const line = popup("Discussion topic").locator(".reorder-insertion");
  await expect(line).toBeVisible();
  const lineBounds = await line.boundingBox();
  assert.ok(lineBounds.height <= 3 && Math.abs(lineBounds.y - mainBounds.y) <= 3, "Show a thin line at the insertion boundary.");
  assert.equal(await page.evaluate(() => window.nativeReorderDrags), 0, "Avoid the native drag cursor/ghost.");
  await page.keyboard.press("Escape");
  await page.mouse.up();
  assert.deepEqual(topicOrder(), ["default", "architecture", "plan"], "Cancelling a drag must not save an order.");
  await expect(topics).toBeFocused();
  await topics.click();
  const planBounds = await popup("Discussion topic").getByRole("button", { name: "Reorder Proposed order of work", exact: true }).boundingBox();
  const lifecycleBounds = await popup("Discussion topic").locator('[data-item-id="architecture"]').boundingBox();
  await page.mouse.move(planBounds.x + planBounds.width / 2, planBounds.y + planBounds.height / 2);
  await page.mouse.down();
  await page.mouse.move(lifecycleBounds.x + 80, lifecycleBounds.y + 3, { steps: 12 });
  await expect(line).toHaveAttribute("data-index", "1");
  const betweenBounds = await line.boundingBox();
  assert.ok(Math.abs(betweenBounds.y - lifecycleBounds.y) <= 3, "The line belongs between the two adjacent items.");
  for (const x of [lifecycleBounds.x + 4, lifecycleBounds.x + 16, lifecycleBounds.x + 80]) {
    await page.mouse.move(x, lifecycleBounds.y + 3);
    assert.equal(await page.evaluate(({ x, y }) => getComputedStyle(document.elementFromPoint(x, y)).cursor,
      { x, y: lifecycleBounds.y + 3 }), "grabbing");
  }
  if (values.out) await page.screenshot({ path: join(values.out, "drag-between-items.png") });
  await page.keyboard.press("Escape"); await page.mouse.up();
  await topics.click();
  await popup("Discussion topic").getByRole("button", { name: "Reorder Agent host lifecycle", exact: true })
    .dragTo(popup("Discussion topic").locator('[data-item-id="default"]'), { targetPosition: { x: 80, y: 3 } });
  await expect.poll(topicOrder).toEqual(["architecture", "default", "plan"]);
  await expect(popup("Discussion topic")).toContainText("Moved Agent host lifecycle to position 1.");
  assert.equal(await topics.getAttribute("data-value"), "architecture");
  assert.deepEqual(owned.topics.state("architecture"), draft);
  assert.equal(await page.getByRole("button", { name: "Reset zoom", exact: true }).innerText(), zoom);
  await expect.poll(() => visibleOrder(peer.getByRole("combobox", { name: "Discussion topic" }))).toEqual(topicOrder());
  const planHandle = popup("Discussion topic").getByRole("button", { name: "Reorder Proposed order of work", exact: true });
  await planHandle.focus(); await page.keyboard.press("Alt+ArrowUp");
  await expect.poll(topicOrder).toEqual(["architecture", "plan", "default"]);
  await expect(planHandle).toBeFocused();
  if (values.out) await page.screenshot({ path: join(values.out, "topics-reordered.png") });
  await page.keyboard.press("Escape");
  await expect(topics).toBeFocused();
  await expect(popup("Discussion topic")).toBeHidden();
  assert.equal(await page.locator(".whiteboard > header").evaluate(element => element.getBoundingClientRect().height), headerHeight);

  await projects.click();
  await popup("Project").getByRole("button", { name: "Reorder Another project", exact: true })
    .dragTo(popup("Project").locator('[data-item-id="default-project"]'), { targetPosition: { x: 80, y: 3 } });
  await expect.poll(projectOrder).toEqual([second.projectId, "default-project", first.projectId]);
  const projectHandle = popup("Project").getByRole("button", { name: `Reorder ${first.name}`, exact: true });
  await projectHandle.focus(); await page.keyboard.press("Alt+ArrowUp");
  await expect.poll(projectOrder).toEqual([second.projectId, first.projectId, "default-project"]);
  await expect(projectHandle).toBeFocused();
  await expect(projects).toHaveAttribute("data-value", "default-project");
  assert.equal(await topics.getAttribute("data-value"), "architecture");
  await expect.poll(() => visibleOrder(peer.getByRole("combobox", { name: "Project", exact: true }))).toEqual(projectOrder());
  if (values.out) await page.screenshot({ path: join(values.out, "projects-reordered.png") });
  await page.keyboard.press("Escape"); await expect(projects).toBeFocused();
  await projects.press("ArrowDown");
  await expect(popup("Project").locator('.reorder-choice[data-value="default-project"]')).toBeFocused();
  await page.keyboard.press("Home");
  await expect(popup("Project").locator(`.reorder-choice[data-value="${second.projectId}"]`)).toBeFocused();
  await page.keyboard.press("Escape");
  await topics.click(); await page.getByLabel("Project goal", { exact: true }).click();
  await expect(popup("Discussion topic")).toBeHidden();
  assert.deepEqual(owned.topics.state("architecture"), draft);

  let inserted;
  await page.route("**/topics/reorder", async route => {
    inserted = await post("topics", { name: "Added by another tab", projectId: "default-project" });
    await route.continue();
  });
  await topics.click();
  await popup("Discussion topic").getByRole("button", { name: "Reorder Main", exact: true }).focus();
  await page.keyboard.press("Alt+ArrowUp");
  await expect(popup("Discussion topic")).toContainText("Order not saved.");
  await expect(page.locator("#whiteboard-message")).toContainText("The list changed.");
  assert.deepEqual(topicOrder(), ["architecture", "plan", "default", inserted.topicId]);
  await page.unroute("**/topics/reorder");
  await page.keyboard.press("Escape");

  const beforeFailure = topicOrder();
  await page.route("**/topics/reorder", route => route.fulfill({
    status: 500, contentType: "application/json", body: JSON.stringify({ error: "Disk unavailable." }),
  }));
  await topics.click();
  await popup("Discussion topic").getByRole("button", { name: "Reorder Main", exact: true }).focus();
  await page.keyboard.press("Alt+ArrowUp");
  await expect(popup("Discussion topic")).toContainText("Disk unavailable.");
  assert.deepEqual(topicOrder(), beforeFailure);
  await page.unroute("**/topics/reorder");
  await page.keyboard.press("Escape");
  let latestPeerOrder;
  await page.route("**/topics/reorder", async route => {
    const response = await route.fetch();
    const expectedOrder = topicOrder();
    latestPeerOrder = [...expectedOrder].reverse();
    await post("topics/reorder", { projectId: "default-project", expectedOrder, order: latestPeerOrder });
    await route.fulfill({ response });
  });
  await topics.click();
  await popup("Discussion topic").getByRole("button", { name: "Reorder Main", exact: true }).focus();
  await page.keyboard.press("Alt+ArrowUp");
  await expect(popup("Discussion topic")).toContainText("Moved Main");
  await expect.poll(() => visibleOrder(topics)).toEqual(latestPeerOrder);
  assert.deepEqual(topicOrder(), latestPeerOrder);
  await page.unroute("**/topics/reorder");
  await page.keyboard.press("Escape");
  assert.deepEqual(writes, []);
  const after = JSON.parse(await readFile(options.stateFile, "utf8"));
  for (const topic of original.topics) assert.deepEqual(after.topics.find(item => item.topicId === topic.topicId), topic);
  assert.deepEqual(after.guides.filter(guide => original.guides.some(old => old.topicId === guide.topicId)), original.guides);
  const savedProjects = projectOrder(), savedTopics = topicOrder();
  await owned.close();
  owned = await startWhiteboard(options);
  assert.deepEqual(projectOrder(), savedProjects);
  assert.deepEqual(topicOrder(), savedTopics);
  await page.goto(owned.info.url); await ready(page);
  assert.deepEqual(await visibleOrder(topics), savedTopics);
  assert.deepEqual(await visibleOrder(projects), savedProjects);
  await page.setViewportSize({ width: 360, height: 755 });
  await topics.click();
  const bounds = await popup("Discussion topic").boundingBox();
  assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 360, `Popup outside viewport: ${JSON.stringify(bounds)}`);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 1400, height: 1000 });
  const extraTopics = [];
  for (let index = 0; index < 24; index++) {
    extraTopics.push(await post("topics", { projectId: "default-project", name: `Scroll destination ${index + 1}` }));
  }
  await expect(dropdownItems(topics)).toHaveCount(savedTopics.length + extraTopics.length);
  await topics.click();
  const scroller = popup("Discussion topic").locator(".reorder-items");
  const sourceId = topicOrder()[0];
  const source = popup("Discussion topic").locator(`.reorder-handle[value="${sourceId}"]`);
  const sourceBounds = await source.boundingBox();
  const scrollBounds = await scroller.boundingBox();
  await page.mouse.move(sourceBounds.x + sourceBounds.width / 2, sourceBounds.y + sourceBounds.height / 2);
  await page.mouse.down();
  await page.mouse.move(scrollBounds.x + 90, scrollBounds.y + scrollBounds.height / 2, { steps: 10 });
  await expect(popup("Discussion topic").locator(".reorder-insertion")).toBeVisible();
  await page.mouse.wheel(0, 170);
  await expect.poll(() => scroller.evaluate(element => element.scrollTop)).toBeGreaterThan(100);
  const wheelScroll = await scroller.evaluate(element => element.scrollTop);
  await page.mouse.move(scrollBounds.x + 90, scrollBounds.y + scrollBounds.height - 4, { steps: 10 });
  await expect.poll(() => scroller.evaluate(element => element.scrollTop), { timeout: 8000 }).toBeGreaterThan(wheelScroll + 250);
  await expect.poll(() => scroller.evaluate(element => element.scrollHeight - element.clientHeight - element.scrollTop), { timeout: 8000 }).toBeLessThan(2);
  const last = popup("Discussion topic").locator(".reorder-row").last();
  const lastBounds = await last.boundingBox();
  await page.mouse.move(lastBounds.x + 90, lastBounds.y + lastBounds.height - 3);
  await expect.poll(() => popup("Discussion topic").locator(".reorder-insertion").getAttribute("data-index")).toBe(String(savedTopics.length + extraTopics.length));
  if (values.out) await page.screenshot({ path: join(values.out, "drag-scrolled.png") });
  await page.mouse.up();
  await expect.poll(() => topicOrder().at(-1)).toBe(sourceId);
  await expect(popup("Discussion topic").getByRole("status")).not.toHaveText("Saving order...");
  const bottomSource = await popup("Discussion topic").locator(`.reorder-handle[value="${sourceId}"]`).boundingBox();
  await page.mouse.move(bottomSource.x + bottomSource.width / 2, bottomSource.y + bottomSource.height / 2);
  await page.mouse.down();
  await page.mouse.move(scrollBounds.x + 90, scrollBounds.y + 3, { steps: 10 });
  await expect.poll(() => scroller.evaluate(element => element.scrollTop), { timeout: 8000 }).toBeLessThan(2);
  const beforeCancel = topicOrder();
  await page.keyboard.press("Escape"); await page.mouse.up();
  assert.deepEqual(topicOrder(), beforeCancel);
  assert.equal(await page.evaluate(() => document.documentElement.classList.contains("whiteboard-reordering")), false);
  await expect(topics).toHaveAttribute("data-value", "default");
  assert.deepEqual(writes, []);
  if (values.out) {
    await page.screenshot({ path: join(values.out, "drag-cancelled.png") });
    await writeFile(join(values.out, "proof.json"), JSON.stringify({
      topicDrag: true, projectDrag: true, keyboardReordering: true, selectionAndZoomPreserved: true,
      peerTabsUpdated: true, lateReplyPreservesNewerPeerOrder: true, staleOrderRejected: true, saveFailureVisibleWithoutReordering: true,
      drawingsDraftsSealsGuidesUnchanged: true, survivesServerRestart: true, narrowPopupFits: true,
      insertionLineAtBoundary: true, stableGrabbingCursor: true, noNativeDragCursor: true,
      wheelDuringDrag: true, edgeAutoScrollBothDirections: true,
    }, null, 2));
  }
  assert.deepEqual(errors, []);
  console.log("Ordering: real project/topic drags, keyboard, focus, selection, zoom, peers, errors, persistence and narrow layout passed.");
} finally {
  await browser?.close();
  await owned.close();
  await rm(directory, { recursive: true, force: true });
}
