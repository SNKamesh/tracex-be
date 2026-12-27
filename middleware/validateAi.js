const MAX_PROMPT_LENGTH = 16000;
const MAX_DOCUMENT_LENGTH = 60000;
const MAX_HISTORY_ITEMS = 20;
const MAX_HISTORY_CONTENT = 4000;

export function sanitizeHistory(history) {
  if (!Array.isArray(history)) return [];
  return history
    .slice(-MAX_HISTORY_ITEMS)
    .filter(
      (item) =>
        item &&
        typeof item === "object" &&
        (item.role === "user" || item.role === "assistant") &&
        typeof item.content === "string" &&
        item.content.trim().length > 0
    )
    .map((item) => ({
      role: item.role,
      content: item.content.trim().slice(0, MAX_HISTORY_CONTENT),
    }));
}

export const validateAiRequest = (req, res, next) => {
  const { prompt, documentText } = req.body || {};

  if (prompt !== undefined) {
    if (typeof prompt !== "string" || !prompt.trim()) {
      return res.status(400).json({
        success: false,
        error: "prompt must be a non-empty string.",
      });
    }
    if (prompt.length > MAX_PROMPT_LENGTH) {
      return res.status(400).json({
        success: false,
        error: `prompt exceeds maximum length of ${MAX_PROMPT_LENGTH} characters.`,
      });
    }
  }

  if (documentText !== undefined) {
    if (typeof documentText !== "string" || !documentText.trim()) {
      return res.status(400).json({
        success: false,
        error: "documentText must be a non-empty string.",
      });
    }
    if (documentText.length > MAX_DOCUMENT_LENGTH) {
      return res.status(400).json({
        success: false,
        error: `documentText exceeds maximum length of ${MAX_DOCUMENT_LENGTH} characters.`,
      });
    }
  }

  if (!prompt && !documentText) {
    return res.status(400).json({
      success: false,
      error: "Missing required fields: prompt or documentText is required.",
    });
  }

  if (req.body.history !== undefined) {
    req.body.history = sanitizeHistory(req.body.history);
  }

  return next();
};