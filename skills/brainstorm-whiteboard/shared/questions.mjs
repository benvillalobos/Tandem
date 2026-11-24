/** @typedef {{ id: string, label: string, answer: string, elementIds: string[] }} Question */

/** @returns {Map<string, Question[]>} */
export function parseQuestionCatalog(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid question catalog.");
  return new Map(Object.entries(value).map(([topicId, questions]) => {
    if (!topicId || !Array.isArray(questions)) throw new Error("Questions must be listed by topic ID.");
    const ids = new Set();
    return [topicId, questions.map((question) => {
      const elementIds = question?.resolvedElementIds ?? question?.elementIds;
      if (!question || !["id", "label", "answer"].every((key) => typeof question[key] === "string" && question[key].trim()) ||
          !Array.isArray(elementIds) || !elementIds.length ||
          !elementIds.every((id) => typeof id === "string" && id.trim())) throw new Error(`Invalid question for topic ${topicId}.`);
      if (ids.has(question.id)) throw new Error(`Duplicate question ID for topic ${topicId}: ${question.id}`);
      ids.add(question.id);
      return { id: question.id, label: question.label, answer: question.answer, elementIds: [...elementIds] };
    })];
  }));
}

/**
 * @template {{ id: string, type: string, opacity: number, strokeColor: string, containerId?: string | null }} T
 * @param {readonly T[]} elements
 * @param {readonly string[]} elementIds
 * @returns {T[]}
 */
export function focusQuestionElements(elements, elementIds) {
  const focused = new Set(elementIds);
  return elements.map((element) => {
    const highlighted = focused.has(element.id) || element.type === "text" && focused.has(element.containerId);
    return highlighted
      ? { ...element, opacity: 100, strokeColor: "#1971c2" }
      : { ...element, opacity: Math.min(element.opacity, 15) };
  });
}
