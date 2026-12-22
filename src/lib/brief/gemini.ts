/**
 * Cliente Gemini (Google AI) para briefs y análisis de soporte.
 * Modelo por defecto: gemini-3.8-flash (familia Gemini 3).
 */

export type GeminiConfig = {
  enabled: boolean;
  apiKey: string;
  model: string;
  fallbackModel: string;
};

export const GEMINI_OPERATION_TIMEOUT_MS = 55_000;
const ATTEMPT_TIMEOUT_MS = 25_000;
const FALLBACK_DELAY_MS = 250;
const MAX_RETRY_AFTER_MS = 2_000;
const TRANSIENT_STATUSES = new Set([408, 429, 500, 502, 503, 504]);
const UNAVAILABLE_MESSAGE = "El análisis con IA no está disponible en este momento. Vuelve a intentarlo en unos minutos.";

export function getGeminiConfig(): GeminiConfig {
  const apiKey = (
    process.env.GEMINI_API_KEY ||
    process.env.GOOGLE_API_KEY ||
    process.env.BRIEF_LLM_API_KEY ||
    ""
  ).trim();
  const enabledFlag = String(process.env.BRIEF_LLM_ENABLED || "1").trim();
  const enabled = enabledFlag !== "0" && enabledFlag.toLowerCase() !== "false" && !!apiKey;
  const model = (
    process.env.GEMINI_MODEL ||
    process.env.BRIEF_LLM_MODEL ||
    "gemini-3.8-flash"
  ).trim();
  const fallbackModel = (process.env.GEMINI_FALLBACK_MODEL ?? "gemini-3.6-flash").trim();
  return { enabled, apiKey, model, fallbackModel };
}

type GeminiGenerateResult = {
  model: string;
  attempts: number;
} & (
  | { ok: true; text: string; error?: never }
  | { ok: false; text: ""; error: string; status: 502 | 503 }
);

export class GeminiGenerationError extends Error {
  constructor(message: string, readonly status: 502 | 503) {
    super(message);
  }
}

type AttemptResult =
  | { ok: true; text: string }
  | { ok: false; status: number; retryAfterMs?: number };

function retryAfterMs(value: string | null): number {
  if (!value) return FALLBACK_DELAY_MS;
  if (/^\d+$/.test(value)) return Number(value) * 1_000;
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : FALLBACK_DELAY_MS;
}

function failureMessage(status: number): string {
  if (TRANSIENT_STATUSES.has(status)) return UNAVAILABLE_MESSAGE;
  if (status === 401 || status === 403) return "El proveedor de IA rechazó el acceso. Contacta al administrador.";
  if (status === 400 || status === 404 || status === 422) return "El proveedor de IA rechazó la solicitud. Contacta al administrador.";
  return "No se pudo obtener una respuesta válida del proveedor de IA.";
}

function extractText(payload: unknown): string {
  const p = payload as {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string }> };
    }>;
  };
  const parts = p?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) return "";
  return parts
    .map((part) => typeof part?.text === "string" ? part.text : "")
    .join("")
    .trim();
}

async function callGeminiOnce(opts: {
  apiKey: string;
  model: string;
  system: string;
  user: string;
  timeoutMs: number;
}): Promise<AttemptResult> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(opts.model)}:generateContent`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs);
  try {
    const res = await fetch(url, {
      method: "POST",
      signal: ctrl.signal,
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": opts.apiKey,
      },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: opts.system }],
        },
        contents: [
          {
            role: "user",
            parts: [{ text: opts.user }],
          },
        ],
        generationConfig: {
          temperature: 0.2,
          topP: 0.9,
          maxOutputTokens: 8192,
        },
      }),
    });
    if (!res.ok) {
      void res.body?.cancel().catch(() => {});
      return { ok: false, status: res.status, retryAfterMs: retryAfterMs(res.headers.get("Retry-After")) };
    }
    const text = extractText(await res.json());
    return text ? { ok: true, text } : { ok: false, status: 200 };
  } catch (error) {
    // Fetch usa TypeError para errores de transporte y AbortError al expirar.
    if (ctrl.signal.aborted) return { ok: false, status: 408 };
    return { ok: false, status: error instanceof TypeError ? 503 : 200 };
  } finally {
    clearTimeout(timer);
  }
}

export async function generateWithGemini(opts: {
  system: string;
  user: string;
  profile?: "support" | "technical";
  model?: string;
  deadline?: number;
  retries?: 0;
}): Promise<GeminiGenerateResult> {
  const cfg = getGeminiConfig();
  // El perfil lo decide el servidor a partir del flujo y la evidencia disponible.
  const preferSupportModel = !opts.model && opts.profile === "support" && cfg.fallbackModel !== "";
  const model = opts.model ?? (preferSupportModel ? cfg.fallbackModel : cfg.model);
  const alternative = preferSupportModel ? cfg.model : cfg.fallbackModel;
  if (!cfg.enabled) {
    return {
      ok: false,
      text: "",
      model,
      error: "La generación con IA no está configurada.",
      status: 502,
      attempts: 0,
    };
  }

  const deadline = opts.deadline ?? performance.now() + GEMINI_OPERATION_TIMEOUT_MS;
  // El Agente de tickets pide un único intento y aplica su propia alternativa local.
  const models = opts.retries !== 0 && alternative && alternative !== model ? [model, alternative] : [model];
  let attempts = 0;
  let lastModel = model;
  let status = 408;
  for (const candidate of models) {
    const timeLeft = deadline - performance.now();
    if (timeLeft < 1) break;
    attempts++;
    lastModel = candidate;
    const result = await callGeminiOnce({
      apiKey: cfg.apiKey,
      model: candidate,
      system: opts.system,
      user: opts.user,
      timeoutMs: Math.min(ATTEMPT_TIMEOUT_MS, timeLeft),
    });
    if (result.ok) return { ...result, model: candidate, attempts };
    status = result.status;
    const delay = result.retryAfterMs ?? FALLBACK_DELAY_MS;
    if (!TRANSIENT_STATUSES.has(status) || attempts === models.length ||
        delay > MAX_RETRY_AFTER_MS || delay >= deadline - performance.now()) break;
    if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
  }
  return {
    ok: false,
    text: "",
    model: lastModel,
    error: failureMessage(status),
    status: TRANSIENT_STATUSES.has(status) ? 503 : 502,
    attempts,
  };
}

const REQUIRED_HEADINGS = [
  /qué tiene que quedar resuelto/i,
  /esquema|m[oó]dulo actual|flujo/i,
  /causa ra[ií]z|alcance funcional/i,
  /impacto/i,
  /alcance de la (correcci[oó]n|entrega)|plan de (correcci[oó]n|trabajo)/i,
];

export function validateBriefMarkdown(md: string): { ok: boolean; missing: string[] } {
  const missing: string[] = [];
  if (!md || md.trim().length < 400) missing.push("contenido insuficiente");
  for (const re of REQUIRED_HEADINGS) {
    if (!re.test(md)) missing.push(re.source);
  }
  return { ok: missing.length === 0, missing };
}
