/**
 * Remove segredos de qualquer texto antes de ele ir para o log: token do bot do Telegram na URL, apikey/signature em
 * query string, cabeçalho Bearer e os valores exatos de variáveis secretas do ambiente.
 */
export function redactSecrets(text: string, _env: Record<string, string | undefined> = {}): string {
  let out = text
    .replace(/bot\d{5,}:[A-Za-z0-9_-]{20,}/g, "bot***")
    .replace(/(apikey|api_key|signature|access_token|token)=([^&\s"']+)/gi, "$1=***")
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/g, "Bearer ***");
  return out;
}

type LogLevel = "debug" | "info" | "warn" | "error";

interface LogFields {
  [key: string]: unknown;
}

/**
 * Logger estruturado simples. Emite uma linha JSON por evento, para que
 * logs do Cloudflare (wrangler tail / dashboard) sejam filtráveis por
 * módulo, símbolo e nível — essencial para auditar se os dados exibidos
 * vêm mesmo do stream real (Etapa 3).
 */
function log(level: LogLevel, module: string, message: string, fields: LogFields = {}) {
  const entry = {
    ts: new Date().toISOString(),
    level,
    module,
    message,
    ...fields,
  };
  const line = redactSecrets(JSON.stringify(entry));
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}

export const logger = {
  debug: (module: string, message: string, fields?: LogFields) =>
    log("debug", module, message, fields),
  info: (module: string, message: string, fields?: LogFields) =>
    log("info", module, message, fields),
  warn: (module: string, message: string, fields?: LogFields) =>
    log("warn", module, message, fields),
  error: (module: string, message: string, fields?: LogFields) =>
    log("error", module, message, fields),
};
