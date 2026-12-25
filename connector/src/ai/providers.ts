/** Claude (Anthropic), ChatGPT (OpenAI) e Gemini (Google, tem chave gratuita): uma pergunta, uma resposta em JSON no formato pedido. */
export interface AiProvider {
  name: "Claude" | "ChatGPT" | "Gemini";
  model: string;
  ask(system: string, user: string, schema: Record<string, unknown>): Promise<unknown>;
}

const TIMEOUT_MS = 60_000;
/** Inclui o raciocínio interno das IAs: curto demais corta a resposta. */
const MAX_TOKENS = 12_000;

async function post(fetchImpl: typeof fetch, name: string, url: string, headers: Record<string, string>, body: unknown): Promise<Record<string, unknown>> {
  const r = await fetchImpl(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
    redirect: "error", // a chave nunca segue para outro servidor
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const text = await r.text();
  if (!r.ok) {
    const hint = r.status === 401 ? " (chave inválida)" : r.status === 429 ? " (limite ou saldo esgotado)" : r.status === 404 ? " (modelo não encontrado)" : "";
    throw new Error(`${name}: HTTP ${r.status}${hint} ${text.slice(0, 160)}`);
  }
  return JSON.parse(text) as Record<string, unknown>;
}

const firstText = (blocks: unknown, type: string): string => {
  const b = (Array.isArray(blocks) ? blocks : []).find((x: { type?: string; text?: string }) => x?.type === type) as { text?: string } | undefined;
  if (!b?.text) throw new Error("resposta sem texto (recusada ou cortada)");
  return b.text;
};

/** Só entram as IAs com chave configurada no Railway. Sem nenhuma, a lista vem vazia. */
export function loadProviders(env: Record<string, string | undefined> = process.env, fetchImpl: typeof fetch = fetch): AiProvider[] {
  const out: AiProvider[] = [];
  const claudeKey = env.ANTHROPIC_API_KEY?.trim();
  if (claudeKey) {
    const model = env.ANTHROPIC_MODEL?.trim() || "claude-sonnet-5-6";
    out.push({
      name: "Claude",
      model,
      async ask(system, user, schema) {
        const j = await post(fetchImpl, "Claude", "https://api.anthropic.com/v1/messages", { "x-api-key": claudeKey, "anthropic-version": "2026-10-21" }, {
          model,
          max_tokens: MAX_TOKENS,
          system,
          messages: [{ role: "user", content: user }],
          output_config: { format: { type: "json_schema", schema } },
        });
        return JSON.parse(firstText(j.content, "text"));
      },
    });
  }
  const openaiKey = env.OPENAI_API_KEY?.trim();
  if (openaiKey) {
    const model = env.OPENAI_MODEL?.trim() || "gpt-6.2-sol";
    out.push({
      name: "ChatGPT",
      model,
      async ask(system, user, schema) {
        const j = await post(fetchImpl, "ChatGPT", "https://api.openai.com/v1/responses", { Authorization: `Bearer ${openaiKey}` }, {
          model,
          max_output_tokens: MAX_TOKENS,
          instructions: system,
          input: user,
          text: { format: { type: "json_schema", name: "resposta", strict: true, schema } },
        });
        const msg = (Array.isArray(j.output) ? j.output : []).find((x: { type?: string }) => x?.type === "message") as { content?: unknown } | undefined;
        return JSON.parse(firstText(msg?.content, "output_text"));
      },
    });
  }
  const geminiKey = env.GEMINI_API_KEY?.trim();
  if (geminiKey) {
    const model = env.GEMINI_MODEL?.trim() || "gemini-3.8-flash";
    out.push({
      name: "Gemini",
      model,
      async ask(system, user, schema) {
        const j = await post(fetchImpl, "Gemini", "https://generativelanguage.googleapis.com/v1beta/interactions", { "x-goog-api-key": geminiKey }, {
          model,
          input: `${system}\n\n${user}`,
          response_format: { type: "text", mime_type: "application/json", schema },
        });
        const step = (Array.isArray(j.steps) ? j.steps : []).filter((x: { type?: string }) => x?.type === "model_output").pop() as { content?: unknown } | undefined;
        return JSON.parse(firstText(step?.content, "text"));
      },
    });
  }
  return out;
}
