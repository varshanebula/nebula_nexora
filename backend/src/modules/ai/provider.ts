import { config } from '../../config.js';
import { AppError } from '../../shared/errors.js';

/**
 * The one place that talks to a language model. Everything else in the app
 * calls `generate()` and neither knows nor cares which provider answers.
 * The provider receives text and returns text: it has no access to the
 * database and cannot take any action.
 */
export interface AiRequest {
  system: string;
  messages: { role: 'user' | 'assistant'; content: string }[];
  /** Ask for a JSON object back. The caller still validates it. */
  json?: boolean;
  maxOutputTokens?: number;
}
interface Provider {
  model: () => string;
  generate(req: AiRequest): Promise<string>;
}

const unavailable = (message: string, status = 502) => new AppError(status, 'AI_UNAVAILABLE', message);

// ── Gemini ──
const GEMINI = 'https://generativelanguage.googleapis.com/v1beta';
let geminiModel = config.AI_MODEL;
const GEMINI_FALLBACK = 'gemini-flash-lite-latest';

async function geminiCall(model: string, req: AiRequest, timeoutMs = 20_000): Promise<Response> {
  return fetch(`${GEMINI}/models/${encodeURIComponent(model)}:generateContent`, {
    method: 'POST',
    // The key travels in a header, never in the URL, so it cannot end up in logs.
    headers: { 'content-type': 'application/json', 'x-goog-api-key': config.AI_API_KEY ?? '' },
    signal: AbortSignal.timeout(timeoutMs),
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: req.system }] },
      contents: req.messages.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
      generationConfig: { temperature: 0.2, maxOutputTokens: req.maxOutputTokens ?? 2048, ...(req.json ? { responseMimeType: 'application/json' } : {}) },
    }),
  });
}

/** If the configured model id is unknown to the provider, pick an available one rather than failing every request. */
async function geminiPickModel(): Promise<string | null> {
  const res = await fetch(`${GEMINI}/models?pageSize=200`, { headers: { 'x-goog-api-key': config.AI_API_KEY ?? '' }, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) return null;
  const data = (await res.json()) as { models?: { name: string; supportedGenerationMethods?: string[] }[] };
  const usable = (data.models ?? []).filter((m) => m.supportedGenerationMethods?.includes('generateContent')).map((m) => m.name.replace(/^models\//, ''));
  const plain = (m: string) => !/(image|tts|audio|live|embedding|vision|thinking|exp)/i.test(m);
  return usable.filter((m) => /flash/i.test(m) && plain(m)).sort().reverse()[0] ?? usable.filter(plain)[0] ?? null;
}

const gemini: Provider = {
  model: () => geminiModel,
  async generate(req) {
    if (!config.AI_API_KEY) throw unavailable('The AI assistant has no API key configured.', 503);
    let res: Response | null = null;
    const busy = (r: Response | null) => !r || r.status === 503 || r.status === 500;
    const attempt = async (model: string, timeoutMs?: number) => {
      try {
        return await geminiCall(model, req, timeoutMs);
      } catch {
        return null; // timed out or unreachable
      }
    };
    res = await attempt(geminiModel);
    if (res?.status === 404) {
      const fallback = await geminiPickModel().catch(() => null);
      if (fallback && fallback !== geminiModel) {
        console.warn(`[ai] model "${geminiModel}" is not available; using "${fallback}" instead`);
        geminiModel = fallback;
        res = await attempt(geminiModel);
      }
    }
    // Slow or overloaded (common on the free tier): answer this request with the lighter model instead.
    if (busy(res) && geminiModel !== GEMINI_FALLBACK) {
      console.warn(`[ai] model "${geminiModel}" is ${res ? `overloaded (${res.status})` : 'not answering'}; using "${GEMINI_FALLBACK}" for this request`);
      res = await attempt(GEMINI_FALLBACK, 40_000);
    }
    if (!res) throw unavailable('The AI service took too long to answer. Try again.', 504);
    if (!res.ok) console.warn(`[ai] provider answered ${res.status}`);
    if (res.status === 429) throw unavailable('The AI service is at its usage limit. Wait a minute and try again.', 429);
    if (res.status === 400 || res.status === 401 || res.status === 403) throw unavailable('The AI service rejected the request. An administrator should check the API key and model.');
    if (!res.ok) throw unavailable('The AI service returned an error. Try again shortly.');

    const data = (await res.json()) as { candidates?: { content?: { parts?: { text?: string }[] }; finishReason?: string }[]; promptFeedback?: { blockReason?: string } };
    if (data.promptFeedback?.blockReason) throw unavailable('The AI service declined to answer this request.', 422);
    const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
    if (!text.trim()) throw unavailable('The AI service returned an empty answer. Try rephrasing.');
    return text;
  },
};

// ── Mock (automated tests only): deterministic answers shaped by a marker in the system prompt ──
const mock: Provider = {
  model: () => 'mock',
  async generate(req) {
    const kind = /\[\[kind:(\w+)\]\]/.exec(req.system)?.[1];
    const last = req.messages.at(-1)?.content ?? '';
    if (kind === 'chat') {
      // Echo part of the context so tests can assert what the model was (and was not) given.
      const context = /<context>([\s\S]*?)<\/context>/.exec(req.system)?.[1]?.trim() ?? '';
      return JSON.stringify({ answer: `MOCK ANSWER about: ${last.slice(0, 80)} || CONTEXT: ${context.slice(0, 6000)}`, citations: ['Information security', 'A policy that does not exist'], suggestions: [{ label: 'Somewhere else', href: 'https://evil.example/steal' }, { label: 'Not allowed', href: '/settings/secret' }] });
    }
    if (kind === 'structure') {
      return JSON.stringify({ summary: 'MOCK SUMMARY of the process.', purpose: 'Mock purpose.', scope: '', dependencies: ['Mock dependency'], procedure: ['Mock step one', 'Mock step two'], commonIssues: [], troubleshooting: '', recovery: '', relatedSystems: [], gaps: '', successorNotes: '' });
    }
    if (kind === 'tasks') {
      return JSON.stringify({ tasks: [{ title: 'Issue contractor badge', description: 'Mock task.', ownerRole: 'IT', dueOffsetDays: -2, isCritical: true }, { title: 'Bad owner', ownerRole: 'CEO', dueOffsetDays: 0 }, { title: 'Offset out of range', ownerRole: 'HR', dueOffsetDays: 9999 }] });
    }
    if (kind === 'reminder') return JSON.stringify({ message: 'MOCK REMINDER: this task is due soon. Could you take a look?' });
    return '{}';
  },
};

const providers: Record<string, Provider | null> = { none: null, gemini, mock };
const provider = providers[config.AI_PROVIDER] ?? null;

// "gemini" without a key behaves as switched off, rather than failing on every call.
export const aiEnabled = provider !== null && (config.AI_PROVIDER !== 'gemini' || !!config.AI_API_KEY);
export const aiInfo = () => ({ enabled: aiEnabled, provider: aiEnabled ? config.AI_PROVIDER : null, model: aiEnabled ? provider!.model() : null });

export async function generate(req: AiRequest): Promise<string> {
  if (!aiEnabled || !provider) throw unavailable('The AI assistant is not switched on.', 503);
  return provider.generate(req);
}
