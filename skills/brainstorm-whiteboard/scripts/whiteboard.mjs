import { readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { resolve } from "node:path";
import { SERVICE, startWhiteboard } from "../server.mjs";
import { loadBackups } from "../shared/backups.mjs";

const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  port: { type: "string" }, url: { type: "string" }, json: { type: "string" }, input: { type: "string" }, assets: { type: "string" },
  topic: { type: "string" }, project: { type: "string" },
  format: { type: "string" }, ids: { type: "string", multiple: true }, "compare-to": { type: "string" },
  out: { type: "string" }, import: { type: "string" }, "questions-file": { type: "string" }, "guides-file": { type: "string" },
  "state-file": { type: "string" },
} });
const parse = (text) => JSON.parse(text.replace(/^\uFEFF/, ""));
try {
  const command = positionals[0];
  if (command === "serve") {
    const port = Number(values.port ?? 0);
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("Use a valid loopback port or 0.");
    const owned = await startWhiteboard({ port, ...(values.assets ? { assetsRoot: resolve(values.assets) } : {}),
      ...(values["state-file"] ? { stateFile: resolve(values["state-file"]) } : {}),
      ...(values.import ? { initialTopics: await loadBackups(resolve(values.import)) } : {}),
      ...(values["questions-file"] ? { initialQuestions: parse(await readFile(values["questions-file"], "utf8")) } : {}),
      ...(values["guides-file"] ? { initialGuides: [parse(await readFile(values["guides-file"], "utf8"))].flat() } : {}) });
    console.log(JSON.stringify(owned.info));
    process.once("SIGINT", () => void owned.close());
    process.once("SIGTERM", () => void owned.close());
  } else {
    if (!["health", "projects", "create-project", "topics", "create-topic", "read", "inspect", "edit", "apply", "seal", "snapshot", "questions", "set-questions", "queued-questions"].includes(command)) {
      throw new Error("Use serve, health, projects, create-project, topics, create-topic, read, inspect, edit, apply, seal, snapshot, questions, set-questions or queued-questions.");
    }
    const url = new URL(values.url);
    if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || !url.port || url.username || url.password) throw new Error("Use the exact loopback URL printed at startup.");
    const health = await (await fetch(new URL("/health", url))).json();
    if (health.service !== SERVICE) throw new Error("This is not the optional whiteboard prototype; no old viewer was adopted.");
    if (command === "health") console.log(JSON.stringify(health));
    else if (["topics", "projects", "queued-questions"].includes(command)) {
      const address = new URL(`/${command}`, url);
      if (command !== "projects" && values.project !== undefined) address.searchParams.set("projectId", values.project);
      if (command === "queued-questions" && values.topic !== undefined) address.searchParams.set("topicId", values.topic);
      const response = await fetch(address, { headers: { "x-whiteboard-instance": health.instanceId } });
      const result = await response.json();
      if (!response.ok) throw new Error(`HTTP ${response.status}: ${result.error}`);
      if (values.out && command === "queued-questions") await writeFile(values.out, `${JSON.stringify(result, null, 2)}\n`, "utf8");
      console.log(JSON.stringify(result));
    }
    else {
      const body = values.input ? await readFile(values.input, "utf8") : values.json ??
        (["read", "inspect", "snapshot", "questions"].includes(command) ? "{}" : null);
      if (body === null) throw new Error(command === "create-topic"
        ? 'Provide --json or --input with {"name":"Discussion name"}.'
        : "Provide --json or --input with the expectedVersionId.");
      const input = parse(body);
      if (values.project !== undefined) {
        if (command !== "create-topic") throw new Error("--project scopes topics and create-topic; content operations use --topic.");
        if (input.projectId !== undefined && input.projectId !== values.project) throw new Error("--project conflicts with the request projectId.");
        input.projectId = values.project;
      }
      if (values.topic !== undefined) {
        if (command === "create-topic") throw new Error("create-topic uses a name, not --topic.");
        if (input.topicId !== undefined && input.topicId !== values.topic) throw new Error("--topic conflicts with the request topicId.");
        input.topicId = values.topic;
      }
      if (command === "read" || command === "inspect") {
        input.format = values.format ?? input.format ?? (command === "inspect" ? "compact" : "scene");
        if (values.ids) input.ids = values.ids;
        if (values["compare-to"]) input.compareTo = values["compare-to"];
      }
      if (command === "apply" && input.includeImage !== false && !values.out) throw new Error("Use --out <snapshot.png> for the apply proof, or explicitly set includeImage:false.");
      const endpoint = command === "create-topic" ? "/topics" : command === "create-project" ? "/projects" : command === "inspect" ? "/read"
        : command === "set-questions" ? "/questions" : `/${command}`;
      const address = new URL(endpoint, url);
      if (command === "questions") address.searchParams.set("topicId", input.topicId ?? health.defaultTopicId);
      const response = await fetch(address, {
        method: command === "questions" ? "GET" : "POST",
        headers: { "Content-Type": "application/json", "x-whiteboard-instance": health.instanceId },
        ...(command === "questions" ? {} : { body: JSON.stringify(input) }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(`HTTP ${response.status}: ${result.error}${result.committed
        ? ` Batch already applied and sealed as ${result.committed.versionId}; do not repeat it. Snapshot that exact version instead.` : ""}`);
      if (result.image && values.out) {
        try {
          await writeFile(values.out, Buffer.from(result.image.dataURL.split(",")[1], "base64"));
        } catch (error) {
          throw new Error(`${command === "apply" ? `Batch already applied and sealed as ${result.versionId}. ` : ""}Could not save snapshot: ${error.message}`);
        }
        const { dataURL, ...metadata } = result.image;
        result.image = { ...metadata, path: resolve(values.out) };
      }
      if (command === "questions" && values.out) {
        await writeFile(values.out, `${JSON.stringify(result, null, 2)}\n`, "utf8");
        console.log(JSON.stringify({ topicId: result.topicId, revision: result.revision, path: resolve(values.out) }));
      } else console.log(JSON.stringify(result));
    }
  }
} catch (error) {
  console.error(`Whiteboard: ${error.message}`); process.exitCode = 1;
}
