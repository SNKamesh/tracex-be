import dotenv from "dotenv";
import Groq from "groq-sdk";

dotenv.config();

let groqClient = null;

export function isGroqConfigured() {
  return Boolean(process.env.GROQ_API_KEY && process.env.GROQ_API_KEY.trim());
}

function getGroqClient() {
  if (!isGroqConfigured()) {
    const error = new Error("GROQ_API_KEY is not configured.");
    error.status = 503;
    error.publicMessage =
      "AI generation service is not configured on this server. Set GROQ_API_KEY to enable AI responses.";
    throw error;
  }
  if (!groqClient) {
    const timeout = Number(process.env.GROQ_TIMEOUT_MS);
    groqClient = new Groq({
      apiKey: process.env.GROQ_API_KEY.trim(),
      timeout: Number.isFinite(timeout) && timeout > 0 ? timeout : 60000,
    });
  }
  return groqClient;
}

export async function generateGroqResponse(prompt, history = [], systemPrompt = "") {
  const client = getGroqClient();
  const model = process.env.GROQ_MODEL?.trim() || "llama-3.1-8b-instant";

  const messages = [];
  if (systemPrompt) {
    messages.push({ role: "system", content: systemPrompt });
  }
  if (Array.isArray(history)) {
    for (const item of history) {
      if (
        item &&
        (item.role === "user" || item.role === "assistant") &&
        typeof item.content === "string"
      ) {
        messages.push({ role: item.role, content: item.content });
      }
    }
  }
  messages.push({ role: "user", content: prompt });

  try {
    const completion = await client.chat.completions.create({
      messages,
      model,
      temperature: 0.4,
      max_tokens: 2048,
    });

    const content = completion.choices?.[0]?.message?.content;
    if (!content) {
      const error = new Error("Empty completion returned by Groq.");
      error.status = 502;
      error.publicMessage = "The AI provider returned an empty response. Please try again.";
      throw error;
    }
    return content;
  } catch (error) {
    if (error?.status === 502 || error?.status === 503) throw error;
    console.error("Groq API Error:", error?.message || error);
    const wrapped = new Error("Failed to generate response from Groq.");
    wrapped.status = 502;
    wrapped.publicMessage = "Failed to generate AI response. Please try again later.";
    throw wrapped;
  }
}