import { env } from "../../config/env";
import { AppError } from "../../utils/errors";

/**
 * The single place that talks to Gemini (used by the Harvest Assistant and the batch-description generator).
 * No tools, no database access: callers pass untrusted data inside delimiters and get plain text back.
 * Credentials come from the server environment only and never appear in responses or logs.
 */
export const TIMEOUT_MS = 12_000;
const SAFETY = ["HARM_CATEGORY_HARASSMENT", "HARM_CATEGORY_HATE_SPEECH", "HARM_CATEGORY_DANGEROUS_CONTENT", "HARM_CATEGORY_SEXUALLY_EXPLICIT"].map((category) => ({ category, threshold: "BLOCK_MEDIUM_AND_ABOVE" }));

export interface GenerateOptions {
  system: string;
  contents: unknown[];
  maxOutputTokens?: number;
  temperature?: number;
  /** Cap applied to the returned text. */
  maxChars: number;
  /** Message used when the key is missing (each feature names itself honestly). */
  unavailableMessage: string;
}

export const geminiConfigured = () => !!env.gemini.apiKey;

export async function generateText(o: GenerateOptions): Promise<string> {
  const key = env.gemini.apiKey;
  if (!key) throw new AppError("AI_UNAVAILABLE", o.unavailableMessage);
  const base = env.gemini.baseOverride ?? "https://generativelanguage.googleapis.com";
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const r = await fetch(`${base}/v1beta/models/${encodeURIComponent(env.gemini.model)}:generateContent`, {
      method: "POST", signal: ctl.signal,
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: o.system }] }, contents: o.contents,
        generationConfig: { maxOutputTokens: o.maxOutputTokens ?? 400, temperature: o.temperature ?? 0.3 },
        safetySettings: SAFETY,
      }),
    });
    if (r.status === 429) throw new AppError("AI_QUOTA", "The AI service has reached its free-tier limit for now. Please try again later.");
    if (!r.ok) {
      // Operator diagnostics only (Vercel logs): provider status and its error text. Never the request, the key or user text.
      const e = (await r.json().catch(() => null)) as { error?: { status?: string; message?: string } } | null;
      console.error(`[gemini] HTTP ${r.status} ${e?.error?.status ?? ""} ${String(e?.error?.message ?? "").replace(/AIza[0-9A-Za-z_-]+/g, "[key]").slice(0, 200)}`);
      throw new AppError("AI_UNAVAILABLE", "The AI service is temporarily unavailable.");
    }
    const j = (await r.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[]; promptFeedback?: { blockReason?: string } };
    const text = j.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("").trim();
    if (!text) throw new AppError("AI_UNAVAILABLE", j.promptFeedback?.blockReason ? "The AI service declined that request." : "The AI service returned no text. Please try again.");
    return text.slice(0, o.maxChars);
  } catch (e) {
    if (e instanceof AppError) throw e;
    console.error(`[gemini] ${(e as Error).name}: ${String((e as Error).message).slice(0, 120)}`);
    if ((e as Error).name === "AbortError") throw new AppError("AI_UNAVAILABLE", "The AI service took too long to answer. Please try again.");
    throw new AppError("AI_UNAVAILABLE", "The AI service is temporarily unavailable.");
  } finally { clearTimeout(t); }
}
