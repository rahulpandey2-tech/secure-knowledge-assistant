import { config } from "./config.js";

export interface LlmRequest {
  system: string;
  user: string;
  maxTokens?: number;
}

/** Minimal chat-completion interface so the agent works with any provider (or none). */
export interface Llm {
  complete(request: LlmRequest): Promise<string>;
}

async function postJson(url: string, headers: Record<string, string>, body: unknown): Promise<any> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(config.llm.timeoutMs),
  });
  if (!response.ok) throw new Error(`LLM request failed with status ${response.status}`);
  return response.json();
}

function anthropic(): Llm {
  const base = config.llm.baseUrl || "https://api.anthropic.com";
  return {
    async complete({ system, user, maxTokens }) {
      const data = await postJson(
        `${base}/v1/messages`,
        { "x-api-key": config.llm.anthropicKey, "anthropic-version": "2023-06-01" },
        {
          model: config.llm.model,
          max_tokens: maxTokens ?? 600,
          temperature: 0,
          system,
          messages: [{ role: "user", content: user }],
        },
      );
      return (data.content ?? []).map((part: { text?: string }) => part.text ?? "").join("").trim();
    },
  };
}

/** Any OpenAI-compatible chat completions endpoint (OpenAI, Azure proxies, Ollama, vLLM, ...). */
function openai(): Llm {
  const base = config.llm.baseUrl || "https://api.openai.com/v1";
  return {
    async complete({ system, user, maxTokens }) {
      const data = await postJson(
        `${base}/chat/completions`,
        { authorization: `Bearer ${config.llm.openaiKey}` },
        {
          model: config.llm.model,
          max_tokens: maxTokens ?? 600,
          temperature: 0,
          messages: [
            { role: "system", content: system },
            { role: "user", content: user },
          ],
        },
      );
      return String(data.choices?.[0]?.message?.content ?? "").trim();
    },
  };
}

/** Returns null when no provider is configured; the agent then uses deterministic fallbacks. */
export function createLlm(): Llm | null {
  const { provider, model, anthropicKey, openaiKey } = config.llm;
  if (provider === "none") return null;
  if (!model) throw new Error("LLM_MODEL must be set when an LLM provider is configured");
  if (provider === "anthropic") {
    if (!anthropicKey) throw new Error("ANTHROPIC_API_KEY is required for LLM_PROVIDER=anthropic");
    return anthropic();
  }
  if (!openaiKey) throw new Error("OPENAI_API_KEY is required for LLM_PROVIDER=openai");
  return openai();
}
