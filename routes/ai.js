import express from "express";
import { generateGroqResponse, isGroqConfigured } from "../services/groq.js";
import { isValidFormatType, processWithGroq } from "../services/notexProcessor.js";
import { validateAiRequest } from "../middleware/validateAi.js";
import { aiRateLimiter } from "../middleware/rateLimit.js";
import { verifyUser } from "../middleware/auth.js";

const router = express.Router();

router.get("/status", (_req, res) => {
  res.status(200).json({
    success: true,
    configured: isGroqConfigured(),
    provider: isGroqConfigured() ? "groq" : null,
  });
});

router.post("/chat", verifyUser, aiRateLimiter, validateAiRequest, async (req, res, next) => {
  try {
    const { prompt, history } = req.body;
    const responseText = await generateGroqResponse(prompt, history);
    return res.status(200).json({
      success: true,
      provider: "groq",
      data: responseText,
    });
  } catch (error) {
    return next(error);
  }
});

router.post("/notex/process", verifyUser, aiRateLimiter, validateAiRequest, async (req, res, next) => {
  try {
    const { documentText, formatType, targetLanguage } = req.body;

    if (!documentText) {
      return res.status(400).json({
        success: false,
        error: "No document text provided.",
      });
    }

    if (!isValidFormatType(formatType)) {
      return res.status(400).json({
        success: false,
        error: "Unsupported NoteX formatType.",
      });
    }

    const structuredNotes = await processWithGroq(documentText, formatType, {
      targetLanguage,
    });

    return res.status(200).json({
      success: true,
      provider: "groq",
      data: structuredNotes,
    });
  } catch (error) {
    return next(error);
  }
});

export default router;
