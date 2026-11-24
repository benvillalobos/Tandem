import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { canonicalScene } from "./scene.mjs";

export async function loadBackups(directory) {
  const manifest = JSON.parse(await readFile(join(directory, "manifest.json"), "utf8"));
  if (!Array.isArray(manifest.topics)) throw new Error("Backup manifest needs a topics array.");
  return Promise.all(manifest.topics.map(async (topic) => {
    if (typeof topic.file !== "string" || basename(topic.file) !== topic.file || /[/\\]/.test(topic.file)) {
      throw new Error("Backup filenames must be plain filenames within the backup directory.");
    }
    const bytes = await readFile(join(directory, topic.file));
    if (createHash("sha256").update(bytes).digest("hex") !== topic.sha256) throw new Error(`Backup checksum mismatch: ${topic.file}`);
    const drawing = JSON.parse(bytes.toString("utf8"));
    if (drawing.type !== "excalidraw" || drawing.version !== 2) throw new Error(`Unsupported Excalidraw backup: ${topic.file}`);
    return { topicId: topic.topicId, name: topic.name, scene: canonicalScene(drawing) };
  }));
}
