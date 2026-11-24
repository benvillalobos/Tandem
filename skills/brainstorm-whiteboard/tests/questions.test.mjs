import assert from "node:assert/strict";
import test from "node:test";
import { focusQuestionElements, parseQuestionCatalog } from "../shared/questions.mjs";
import { createBoard } from "../shared/store.mjs";
import { flowElements } from "../scripts/example.mjs";

test("questions are scoped to a topic and malformed lists fail explicitly", () => {
  const question = { id: "shared-host", label: "Two windows?", answer: "One host.", elementIds: ["node-1"] };
  const catalog = parseQuestionCatalog({ architecture: [question], lifecycle: [] });
  assert.deepEqual(catalog.get("architecture"), [question]);
  assert.deepEqual(catalog.get("lifecycle"), []);
  assert.equal(catalog.get("other"), undefined);
  assert.throws(() => parseQuestionCatalog({ architecture: [question, question] }), /Duplicate question ID/);
  assert.throws(() => parseQuestionCatalog({ architecture: [{ ...question, elementIds: [] }] }), /Invalid question/);
  assert.throws(() => parseQuestionCatalog({ architecture: {} }), /listed by topic ID/);
});

test("question focus highlights bound labels and explicit arrows without changing the board or seal", () => {
  const board = createBoard();
  const edited = board.edit({ expectedVersionId: board.state().versionId,
    operations: flowElements().map((element) => ({ op: "add", element })) });
  board.seal({ expectedVersionId: edited.versionId });
  const before = structuredClone(board.state());
  const original = before.scene.elements;
  const projected = focusQuestionElements(original, ["node-1", "arrow-1"]);
  assert.equal(projected.find((element) => element.id === "node-1").strokeColor, "#1971c2");
  assert.equal(projected.find((element) => element.id === "label-1").opacity, 100);
  assert.equal(projected.find((element) => element.id === "arrow-1").opacity, 100);
  assert.equal(projected.find((element) => element.id === "node-2").opacity, 15);
  assert.deepEqual(board.state(), before);
  assert.deepEqual(board.read().scene.elements, original);
  assert.deepEqual(focusQuestionElements(original, ["node-2"]).find((element) => element.id === "node-1").opacity, 15);
});
