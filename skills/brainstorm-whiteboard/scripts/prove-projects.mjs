import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { chromium, expect } from "@playwright/test";
import { startWhiteboard } from "../server.mjs";
import { clickMoreAction, dropdownItems, flowElements, selectDropdown } from "./example.mjs";

const { values } = parseArgs({ options: { out: { type: "string" } } });
if (values.out) await mkdir(values.out, { recursive: true });
const owned = await startWhiteboard({
  assetsRoot: fileURLToPath(new URL("../dist-projects/", import.meta.url)),
  initialTopics: [{ topicId: "entry", name: "Existing lifecycle", scene: { elements: flowElements() } }],
});
let browser;
try {
  const headers = { "Content-Type": "application/json", "x-whiteboard-instance": owned.info.instanceId };
  const guide = owned.guides.read("entry", owned.topics.state("entry").scene);
  const questionResponse = await fetch(new URL("questions", owned.info.url), { method: "POST", headers, body: JSON.stringify({
    topicId: "entry", expectedRevision: guide.revision,
    questions: [{ id: "why", label: "Why does it stop?", answer: "The parent owns shutdown.", elementIds: ["node-1"] }],
  }) });
  assert.equal(questionResponse.status, 200);
  browser = await chromium.launch({ headless: true,
    ...(process.platform === "win32" ? { channel: process.env.WHITEBOARD_BROWSER_CHANNEL ?? "msedge" } : {}) });
  const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(owned.info.url);
  const projects = page.getByRole("combobox", { name: "Project", exact: true });
  const topics = page.getByRole("combobox", { name: "Discussion topic" });
  const goal = page.getByLabel("Project goal", { exact: true });
  const ready = async topicId => {
    await expect(topics).toHaveAttribute("data-value", topicId);
    await expect(page.locator(".version")).toHaveAttribute("title", owned.topics.state(topicId).versionId);
    await expect(topics).toBeEnabled();
    await page.evaluate(() => new Promise(requestAnimationFrame));
  };
  await ready("default");
  const more = page.locator(".more-menu > summary");
  const seal = page.getByRole("button", { name: "Seal version", exact: true });
  await expect(seal).toBeHidden();
  await expect(page.getByRole("status", { exact: true })).toBeEmpty();
  await expect(page.getByText("Whiteboard", { exact: true })).toBeVisible();
  await expect(page.locator(".version")).toBeHidden();
  await expect(page.getByRole("button", { name: "New topic", exact: true })).toBeHidden();
  await expect(page.getByRole("button", { name: "Fit diagram", exact: true })).toBeHidden();
  await expect(page.getByRole("button", { name: "Reset to latest sealed", exact: true })).toBeHidden();
  assert.equal(await goal.locator("strong").evaluate(element => getComputedStyle(element).fontWeight), "700");
  const headerHeight = await page.locator(".whiteboard > header").evaluate(element => element.getBoundingClientRect().height);
  const initialState = owned.topics.state();
  await more.focus(); await page.keyboard.press("Enter");
  await expect(page.locator(".version")).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "New project", exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(more).toBeFocused();
  await expect(page.locator(".version")).toBeHidden();
  await more.click(); await goal.click();
  await expect(page.locator(".version")).toBeHidden();
  await clickMoreAction(page, "Fit diagram");
  await expect(more).toBeFocused();
  await expect(page.locator(".version")).toBeHidden();
  assert.equal(await page.locator(".whiteboard > header").evaluate(element => element.getBoundingClientRect().height), headerHeight);
  assert.deepEqual(owned.topics.state(), initialState);
  await expect(projects).toHaveAttribute("data-value", "default-project");
  await selectDropdown(topics, "entry");
  await ready("entry");
  const original = owned.topics.state("entry");
  const zoom = page.getByRole("button", { name: "Reset zoom", exact: true });
  await page.getByRole("button", { name: "Zoom out", exact: true }).click();
  const scale = await zoom.innerText();
  const projectName = "Automations on unattended agent hosts";
  const projectGoal = "Prevent an agent host from idling out while it owns enabled, pending scheduled work, so that work can run without a connected client or active chat.";
  const answers = [projectName, projectGoal];
  const dialogs = dialog => dialog.accept(answers.shift());
  page.on("dialog", dialogs);
  await clickMoreAction(page, "New project");
  await expect(dropdownItems(projects).filter({ hasText: projectName })).toHaveCount(1);
  page.off("dialog", dialogs);
  await ready("entry");
  const second = owned.topics.listProjects().projects.find(project => project.name === projectName);
  await selectDropdown(projects, second.projectId);
  await ready(second.defaultTopicId);
  await expect(goal).toHaveText("Goal " + projectGoal);
  assert.deepEqual(await dropdownItems(topics).allTextContents(), ["Main"]);
  await expect(zoom).toHaveText(scale);
  await expect(page.getByRole("combobox", { name: "Question", exact: true })).toBeDisabled();
  page.once("dialog", dialog => dialog.accept("Second-project topic"));
  await clickMoreAction(page, "New topic");
  await expect(dropdownItems(topics).filter({ hasText: "Second-project topic" })).toHaveCount(1);
  const secondTopic = owned.topics.list(second.projectId).topics.find(topic => topic.name === "Second-project topic");
  assert.equal(owned.topics.get(secondTopic.topicId).projectId, second.projectId);
  await selectDropdown(topics, secondTopic.topicId); await ready(secondTopic.topicId);
  const secondBefore = owned.topics.state(secondTopic.topicId);
  await selectDropdown(projects, "default-project"); await ready("entry");
  assert.ok(!(await dropdownItems(topics).allTextContents()).includes("Second-project topic"));
  await expect(zoom).toHaveText(scale);
  assert.deepEqual(owned.topics.state("entry"), original);
  await page.getByRole("combobox", { name: "Question", exact: true }).selectOption("why");
  await expect(page.locator("#question-answer-text")).toHaveText("The parent owns shutdown.");
  await selectDropdown(projects, second.projectId); await ready(secondTopic.topicId);
  await expect(page.locator("#question-answer-panel")).toHaveCount(0);
  await expect(goal).toContainText(second.goal);
  await selectDropdown(projects, "default-project"); await ready("entry");
  await zoom.click();
  await selectDropdown(topics, "default"); await ready("default");
  await selectDropdown(topics, "entry"); await ready("entry");
  const canvas = await page.locator("canvas.interactive").boundingBox();
  await page.mouse.dblclick(canvas.x + 490, canvas.y + 230);
  await expect(page.locator("textarea.excalidraw-wysiwyg")).toBeVisible();
  await expect(projects).toBeDisabled();
  await expect(page.getByRole("button", { name: "New project", exact: true, includeHidden: true })).toBeDisabled();
  await page.locator("textarea.excalidraw-wysiwyg").fill("Preserved project draft");
  await page.keyboard.press("Escape");
  await expect.poll(() => owned.topics.state("entry").scene.elements.find(element => element.id === "label-2").originalText).toBe("Preserved project draft");
  await ready("entry");
  const draft = owned.topics.state("entry");
  await selectDropdown(projects, second.projectId); await ready(secondTopic.topicId);
  assert.deepEqual(owned.topics.state(secondTopic.topicId), secondBefore);
  await selectDropdown(projects, "default-project"); await ready("entry");
  assert.deepEqual(owned.topics.state("entry"), draft);
  await expect(seal).toBeVisible();
  await expect(page.getByRole("status", { exact: true })).toBeEmpty();
  const sealBounds = await seal.boundingBox(), moreBounds = await more.boundingBox();
  assert.ok(sealBounds.x + sealBounds.width <= moreBounds.x && Math.abs(sealBounds.y - moreBounds.y) <= 2,
    "Seal must be immediately left of More on the same row.");
  assert.deepEqual(owned.topics.get("entry").board.read({ target: original.versionId }).scene, original.scene);
  if (values.out) await page.screenshot({ path: join(values.out, "unsealed-action.png") });
  await seal.click();
  await expect(seal).toBeHidden();
  await expect(page.getByRole("status", { exact: true })).toBeEmpty();
  await expect(more).toBeFocused();
  assert.equal(owned.topics.state("entry").versionId, draft.versionId);
  assert.equal(owned.topics.state("entry").hasUnsealedChanges, false);
  const peerDraftResponse = await fetch(new URL("edit", owned.info.url), {
    method: "POST", headers, body: JSON.stringify({
      topicId: "entry", expectedVersionId: draft.versionId,
      operations: [{ op: "update", id: "node-1", set: { backgroundColor: "#fff3bf" } }],
    }),
  });
  assert.equal(peerDraftResponse.status, 200);
  const peerDraft = await peerDraftResponse.json();
  await expect(seal).toBeVisible();
  await seal.focus();
  const peerSealResponse = await fetch(new URL("seal", owned.info.url), {
    method: "POST", headers, body: JSON.stringify({ topicId: "entry", expectedVersionId: peerDraft.versionId }),
  });
  assert.equal(peerSealResponse.status, 200);
  await expect(seal).toBeHidden();
  await expect(more).toBeFocused();
  await expect(page.getByRole("status", { exact: true })).toBeEmpty();
  assert.deepEqual(owned.topics.get("entry").board.read().scene, owned.topics.state("entry").scene);

  const listedBefore = owned.topics.listProjects();
  page.once("dialog", dialog => dialog.dismiss());
  await clickMoreAction(page, "New project");
  assert.deepEqual(owned.topics.listProjects(), listedBefore);
  const projectCount = owned.topics.listProjects().projects.length;
  const failedAnswers = ["Cancelled goal"];
  const cancelGoal = dialog => failedAnswers.length ? dialog.accept(failedAnswers.shift()) : dialog.dismiss();
  page.on("dialog", cancelGoal);
  await clickMoreAction(page, "New project");
  page.off("dialog", cancelGoal);
  assert.equal(owned.topics.listProjects().projects.length, projectCount);
  await selectDropdown(projects, second.projectId); await ready(secondTopic.topicId);
  if (values.out) {
    await page.screenshot({ path: join(values.out, "projects-desktop.png") });
    await page.setViewportSize({ width: 619, height: 755 });
    await expect(goal).toBeVisible();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    const compactHeight = await page.locator(".whiteboard > header").evaluate(element => element.getBoundingClientRect().height);
    assert.ok(compactHeight <= 170, `Header should give the canvas more space: ${compactHeight}px`);
    const beforeMenu = owned.topics.state(secondTopic.topicId);
    await more.click();
    await expect(page.locator(".version")).toBeVisible();
    const panel = await page.locator(".more-actions").boundingBox();
    assert.ok(panel.x >= 0 && panel.x + panel.width <= 619);
    assert.equal(await page.locator(".whiteboard > header").evaluate(element => element.getBoundingClientRect().height), compactHeight);
    await page.screenshot({ path: join(values.out, "more-menu-narrow.png") });
    await page.keyboard.press("Escape");
    assert.deepEqual(owned.topics.state(secondTopic.topicId), beforeMenu);
    await page.screenshot({ path: join(values.out, "projects-narrow.png") });
    await writeFile(join(values.out, "projects-proof.json"), JSON.stringify({
      projectCreation: true, goalVisible: true, topicIsolation: true, lastTopicRestored: true,
      zoomPreserved: true, questionFocusCleared: true, draftPreserved: true, editingBlocksProjectSwitch: true,
      cancelledCreationDoesNotCreate: true, noPageErrors: errors.length === 0,
      sealOnlyForDrafts: true, sealLeftOfMore: true, localAndPeerSealRestoreFocus: true,
    }, null, 2));
  }
  assert.deepEqual(errors, []);
  console.log("Projects: browser creation, scoped topics, goals, switching, zoom, drafts, editing guards and cancellation passed.");
} finally {
  await browser?.close();
  await owned.close();
}
