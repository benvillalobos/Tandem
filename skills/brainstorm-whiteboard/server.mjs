import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { readFile, realpath } from "node:fs/promises";
import { closeSync, existsSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { createTopics, DEFAULT_PROJECT_ID, DEFAULT_TOPIC_ID } from "./shared/topics.mjs";
import { BoardError, isRecord } from "./shared/scene.mjs";
import { createGuides } from "./shared/guides.mjs";
import { createQuestionQueue } from "./shared/queued-questions.mjs";
import { authorActions } from "./shared/authoring.mjs";

export const SERVICE = "optional-whiteboard/v1";
const assets = fileURLToPath(new URL("./dist/", import.meta.url));
const mime = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css",
  ".woff2": "font/woff2", ".woff": "font/woff", ".png": "image/png", ".svg": "image/svg+xml" };
async function jsonBody(request) {
  const chunks = []; let size = 0;
  for await (const chunk of request) { size += chunk.length; if (size <= 2 * 1024 * 1024) chunks.push(chunk); }
  if (size > 2 * 1024 * 1024) throw new BoardError(413, "Request exceeds the prototype's 2 MiB limit.");
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw new BoardError(400, "A JSON request body is required."); }
}
export async function startWhiteboard({ port = 0, assetsRoot = assets, initialTopics = [], initialQuestions = {}, initialGuides = [], stateFile } = {}) {
  assetsRoot = await realpath(assetsRoot);
  await readFile(resolve(assetsRoot, "index.html"));
  if (stateFile && (initialTopics.length || initialGuides.length || Object.keys(initialQuestions).length)) {
    throw new Error("Use a saved board or an import, not both.");
  }
  const savedExists = stateFile && existsSync(stateFile);
  const saved = savedExists ? JSON.parse(readFileSync(stateFile, "utf8")) : undefined;
  if (savedExists && (!isRecord(saved) || ![1, 2, 3].includes(saved.format) || !Array.isArray(saved.topics) || !Array.isArray(saved.guides) ||
      saved.format >= 2 && !Array.isArray(saved.projects) || saved.format === 3 && !isRecord(saved.queuedQuestions) ||
      !saved.topics.some((topic) => topic?.topicId === DEFAULT_TOPIC_ID) || saved.topics.some((topic) => !isRecord(topic?.savedBoard)))) {
    throw new Error("Unsupported saved whiteboard.");
  }
  let topics = createTopics(saved ? saved.topics : initialTopics, saved?.format >= 2 ? saved.projects : undefined);
  let guides = createGuides(saved?.guides, topics);
  let questionQueue = createQuestionQueue(saved?.queuedQuestions, topics);
  const instanceId = randomUUID(), clients = new Map(), renderJobs = new Map();
  for (const [topicId, questions] of Object.entries(initialQuestions)) {
    const scene = topics.get(topicId).board.state().scene;
    guides.update(topicId, { expectedRevision: guides.read(topicId, scene).revision, questions }, scene);
  }
  for (const guide of initialGuides) {
    const scene = topics.get(guide.topicId).board.state().scene;
    guides.update(guide.topicId, { expectedRevision: guides.read(guide.topicId, scene).revision, paths: guide.paths,
      questions: guide.questions.map(({ id, label, answer, elementIds, pathIds }) => ({ id, label, answer, elementIds, pathIds })) }, scene);
  }
  let lock;
  const lockFile = stateFile ? `${stateFile}.lock` : undefined;
  const releaseLock = () => {
    if (lock !== undefined) { closeSync(lock); lock = undefined; unlinkSync(lockFile); }
  };
  if (stateFile) {
    lock = openSync(lockFile, "wx");
    try { writeFileSync(lock, JSON.stringify({ pid: process.pid, port })); }
    catch (error) { releaseLock(); throw error; }
  }
  const exportState = () => ({ format: 3, projects: topics.listProjects().projects, topics: topics.exportState(), guides: guides.exportState(),
    queuedQuestions: questionQueue.exportState() });
  const persist = () => {
    if (!stateFile) return;
    const temporary = `${stateFile}.${instanceId}.tmp`;
    try {
      writeFileSync(temporary, JSON.stringify(exportState()));
      renameSync(temporary, stateFile);
    } finally {
      if (existsSync(temporary)) unlinkSync(temporary);
    }
  };
  const mutate = (operation) => {
    if (!stateFile) return operation();
    const before = exportState();
    try {
      const result = operation();
      persist();
      return result;
    } catch (error) {
      topics = createTopics(before.topics, before.projects);
      guides = createGuides(before.guides, topics);
      questionQueue = createQuestionQueue(before.queuedQuestions, topics);
      throw error;
    }
  };
  let url, renderer;
  const broadcast = (topicId) => {
    const data = `data: ${JSON.stringify(topics.state(topicId))}\n\n`;
    for (const [response, selectedTopicId] of clients) if (selectedTopicId === topicId) response.write(data);
  };
  const broadcastCatalog = () => {
    for (const [response] of clients) {
      response.write(`event: projects\ndata: ${JSON.stringify(topics.listProjects())}\n\n`);
      response.write(`event: topics\ndata: ${JSON.stringify(topics.list())}\n\n`);
    }
  };
  const json = (response, status, value) => response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(value));
  async function image(snapshot) {
    const token = randomUUID(); renderJobs.set(token, snapshot);
    let page;
    try {
      if (!renderer) {
        renderer = import("@playwright/test").then(({ chromium }) => chromium.launch({ headless: true,
          ...(process.platform === "win32" ? { channel: process.env.WHITEBOARD_BROWSER_CHANNEL ?? "msedge" } :
            process.env.WHITEBOARD_BROWSER_CHANNEL ? { channel: process.env.WHITEBOARD_BROWSER_CHANNEL } : {}) }))
          .catch((error) => { renderer = undefined; throw error; });
      }
      page = await (await renderer).newPage();
      await page.goto(`${url}render?token=${token}`);
      await page.waitForFunction(() => window.__whiteboardRender !== undefined, undefined, { timeout: 20_000 });
      const result = await page.evaluate(() => window.__whiteboardRender);
      if (result.error) throw new Error(result.error);
      if (result.versionId !== snapshot.versionId || result.topicId !== snapshot.topicId) throw new Error("Renderer returned a different topic or sealed version.");
      return result;
    } catch (error) {
      throw new BoardError(503, `Sealed PNG rendering unavailable: ${error.message}. Use installed Edge or prepare Playwright Chromium; native reads remain available.`);
    } finally { renderJobs.delete(token); await page?.close(); }
  }
  const server = createServer(async (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");
    if (!url || request.headers.host !== new URL(url).host || request.headers.origin && request.headers.origin !== new URL(url).origin) {
      json(response, 403, { error: "Only this loopback origin is accepted." }); return;
    }
    let path;
    try { path = new URL(request.url, url); }
    catch { json(response, 400, { error: "Invalid request URL." }); return; }
    let requestedTopic, committed;
    try {
      if (request.method === "GET" && path.pathname === "/health") {
        json(response, 200, { service: SERVICE, instanceId, url, pid: process.pid, memoryOnly: !stateFile, defaultProjectId: DEFAULT_PROJECT_ID, defaultTopicId: DEFAULT_TOPIC_ID }); return;
      }
      if (request.method === "GET" && path.pathname === "/events") {
        if (path.searchParams.get("instanceId") !== instanceId) throw new BoardError(403, "Viewer instance changed; reload explicitly.");
        const topic = topics.get(path.searchParams.has("topicId") ? path.searchParams.get("topicId") : DEFAULT_TOPIC_ID);
        response.writeHead(200, { "Content-Type": "text/event-stream", Connection: "keep-alive" });
        response.write(`event: projects\ndata: ${JSON.stringify(topics.listProjects())}\n\n`);
        response.write(`event: topics\ndata: ${JSON.stringify(topics.list())}\n\n`);
        response.write(`data: ${JSON.stringify(topics.state(topic.topicId))}\n\n`); clients.set(response, topic.topicId);
        response.write(`event: questions\ndata: ${JSON.stringify(guides.read(topic.topicId, topic.board.state().scene))}\n\n`);
        response.write(`event: queued-questions\ndata: ${JSON.stringify(questionQueue.read())}\n\n`);
        request.on("close", () => clients.delete(response)); return;
      }
      if (path.pathname === "/projects" && ["GET", "POST"].includes(request.method)) {
        if (request.headers["x-whiteboard-instance"] !== instanceId) throw new BoardError(403, "Wrong whiteboard instance.");
        if (request.method === "GET") { json(response, 200, topics.listProjects()); return; }
        if (!request.headers["content-type"]?.startsWith("application/json")) throw new BoardError(415, "Use application/json.");
        const body = await jsonBody(request);
        const created = mutate(() => topics.createProject(body));
        broadcastCatalog();
        json(response, 201, created); return;
      }
      if (path.pathname === "/topics" && ["GET", "POST"].includes(request.method)) {
        if (request.headers["x-whiteboard-instance"] !== instanceId) throw new BoardError(403, "Wrong whiteboard instance.");
        if (request.method === "GET") { json(response, 200, topics.list(path.searchParams.has("projectId") ? path.searchParams.get("projectId") : undefined)); return; }
        if (!request.headers["content-type"]?.startsWith("application/json")) throw new BoardError(415, "Use application/json.");
        const body = await jsonBody(request);
        const created = mutate(() => topics.create(body));
        broadcastCatalog();
        json(response, 201, created); return;
      }
      if (request.method === "POST" && ["/projects/reorder", "/topics/reorder"].includes(path.pathname)) {
        if (request.headers["x-whiteboard-instance"] !== instanceId) throw new BoardError(403, "Wrong whiteboard instance.");
        if (!request.headers["content-type"]?.startsWith("application/json")) throw new BoardError(415, "Use application/json.");
        const body = await jsonBody(request);
        if (!isRecord(body)) throw new BoardError(400, "A reorder request must be an object.");
        let result;
        if (path.pathname === "/topics/reorder") {
          const { projectId, ...input } = body;
          if (typeof projectId !== "string" || !projectId) throw new BoardError(400, "Topic ordering requires projectId.");
          result = mutate(() => topics.reorderTopics(projectId, input));
        } else {
          result = mutate(() => topics.reorderProjects(body));
        }
        broadcastCatalog();
        json(response, 200, result); return;
      }
      if (request.method === "GET" && path.pathname.startsWith("/render-job/")) {
        const snapshot = renderJobs.get(path.pathname.slice("/render-job/".length));
        if (!snapshot) throw new BoardError(404, "Render capture is unavailable.");
        json(response, 200, snapshot); return;
      }
      if (path.pathname === "/queued-questions" && ["GET", "POST"].includes(request.method)) {
        if (request.headers["x-whiteboard-instance"] !== instanceId) throw new BoardError(403, "Wrong whiteboard instance.");
        if (request.method === "GET") {
          json(response, 200, questionQueue.read({
            projectId: path.searchParams.get("projectId") ?? undefined, topicId: path.searchParams.get("topicId") ?? undefined,
          })); return;
        }
        if (!request.headers["content-type"]?.startsWith("application/json")) throw new BoardError(415, "Use application/json.");
        const body = await jsonBody(request);
        const result = mutate(() => questionQueue.add(body));
        for (const [client] of clients) client.write(`event: queued-questions\ndata: ${JSON.stringify(result)}\n\n`);
        json(response, 200, result); return;
      }
      if (path.pathname === "/questions" && ["GET", "POST"].includes(request.method)) {
        if (request.headers["x-whiteboard-instance"] !== instanceId) throw new BoardError(403, "Wrong whiteboard instance.");
        if (request.method === "GET") {
          const topic = topics.get(path.searchParams.get("topicId") ?? DEFAULT_TOPIC_ID);
          json(response, 200, guides.read(topic.topicId, topic.board.state().scene)); return;
        }
        if (!request.headers["content-type"]?.startsWith("application/json")) throw new BoardError(415, "Use application/json.");
        const body = await jsonBody(request);
        if (!isRecord(body)) throw new BoardError(400, "A question update must be an object.");
        const { topicId = DEFAULT_TOPIC_ID, ...input } = body;
        requestedTopic = topics.get(topicId);
        const result = mutate(() => guides.update(topicId, input, requestedTopic.board.state().scene));
        for (const [client, selectedTopicId] of clients) if (selectedTopicId === topicId) {
          client.write(`event: questions\ndata: ${JSON.stringify(result)}\n\n`);
        }
        json(response, 200, result); return;
      }
      if (request.method === "POST" && ["/read", "/edit", "/seal", "/snapshot", "/apply"].includes(path.pathname)) {
        if (request.headers["x-whiteboard-instance"] !== instanceId) throw new BoardError(403, "Wrong whiteboard instance.");
        if (!request.headers["content-type"]?.startsWith("application/json")) throw new BoardError(415, "Use application/json.");
        const body = await jsonBody(request);
        if (!isRecord(body)) throw new BoardError(400, "A JSON operation object is required.");
        const { topicId = DEFAULT_TOPIC_ID, ...input } = body;
        requestedTopic = topics.get(topicId);
        const activeBoard = requestedTopic.board;
        if (path.pathname === "/read" || path.pathname === "/snapshot") {
          const snapshotOnly = path.pathname === "/snapshot";
          if (snapshotOnly && (!isRecord(input) || Object.keys(input).some((key) => key !== "target"))) {
            throw new BoardError(400, "Use snapshot({target?: 'latest' | exactSealedVersionId}).");
          }
          const captured = { topicId, topicName: requestedTopic.name, ...activeBoard.read(input) };
          if (snapshotOnly || input.includeImage) captured.image = await image({
            ...captured, scene: activeBoard.read({ target: captured.versionId }).scene,
          });
          json(response, 200, snapshotOnly ? {
            topicId, topicName: requestedTopic.name, versionId: captured.versionId,
            sealed: true, hasUnsealedChanges: captured.hasUnsealedChanges, image: captured.image,
          } : captured);
        } else if (path.pathname === "/apply") {
          if (Object.keys(input).some((key) => !["expectedVersionId", "operations", "actions", "includeImage"].includes(key)) ||
              (input.operations === undefined) === (input.actions === undefined) ||
              input.includeImage !== undefined && typeof input.includeImage !== "boolean") {
            throw new BoardError(400, "Use expectedVersionId and either operations or authoring actions, with optional includeImage.");
          }
          const before = activeBoard.state();
          if (before.versionId !== input.expectedVersionId || before.hasUnsealedChanges) {
            throw new BoardError(409, "Read the next sealed handoff before applying a batch. No pending work was sealed.");
          }
          const operations = input.actions === undefined ? input.operations : authorActions(before.scene, input.actions);
          const result = mutate(() => {
            const edited = activeBoard.edit({ expectedVersionId: input.expectedVersionId, operations });
            activeBoard.seal({ expectedVersionId: edited.versionId });
            return edited;
          });
          committed = { topicId, versionId: result.versionId, sealed: true, effects: {
            added: result.effects.added.length, changed: result.effects.changed.length, removed: result.effects.removed.length,
          } };
          broadcast(topicId);
          const captured = { topicId, topicName: requestedTopic.name, ...activeBoard.read({ target: result.versionId }) };
          json(response, 200, { ...committed, ...(input.includeImage === false ? {} : { image: await image(captured) }) });
        } else if (path.pathname === "/edit") {
          const result = mutate(() => activeBoard.edit(input)); broadcast(topicId);
          json(response, 200, { topicId, topicName: requestedTopic.name, ...result });
        } else {
          const result = mutate(() => activeBoard.seal(input)); broadcast(topicId);
          json(response, 200, { topicId, topicName: requestedTopic.name, ...result });
        }
        return;
      }
      if (request.method !== "GET") throw new BoardError(405, "Use the documented content operation endpoints.");
      const pathname = decodeURIComponent(path.pathname);
      if (pathname.includes("\\") || pathname.includes("\0")) throw new BoardError(400, "Invalid asset path.");
      const file = await realpath(resolve(assetsRoot, `.${pathname === "/" || pathname === "/render" ? "/index.html" : pathname}`));
      const suffix = relative(assetsRoot, file);
      if (suffix === ".." || suffix.startsWith(`..${sep}`) || isAbsolute(suffix)) throw new BoardError(403, "Outside viewer assets.");
      response.writeHead(200, { "Content-Type": mime[extname(file)] ?? "application/octet-stream" }).end(await readFile(file));
    } catch (error) {
      const status = error.status ?? (error.code === "ENOENT" ? 404 : 500);
      if (status >= 500) console.error("Whiteboard request failed:", error);
      json(response, status, { error: error.message, ...(committed ? { committed } : {}), ...(status === 409 && requestedTopic
        ? { topicId: requestedTopic.topicId, versionId: requestedTopic.board.state().versionId } : {}) });
    }
  });
  try {
    await new Promise((done, reject) => { server.once("error", reject); server.listen(port, "127.0.0.1", done); });
    persist();
  } catch (error) {
    if (server.listening) await new Promise((done) => server.close(done));
    releaseLock();
    throw error;
  }
  url = `http://127.0.0.1:${server.address().port}/`;
  return {
    server, get board() { return topics.get().board; }, get topics() { return topics; }, get guides() { return guides; },
    info: { service: SERVICE, instanceId, url, pid: process.pid, memoryOnly: !stateFile, defaultTopicId: DEFAULT_TOPIC_ID },
    async close() {
      for (const [client] of clients) client.end();
      try { if (renderer) await (await renderer).close(); }
      finally {
        await new Promise((done) => server.close(done));
        releaseLock();
      }
    },
  };
}
