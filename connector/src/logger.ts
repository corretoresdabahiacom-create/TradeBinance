/**
 * Remove segredos de qualquer texto antes de ele ir para o log: token do bot do Telegram na URL, apikey/signature em
 * query string, cabeçalho Bearer e os valores exatos de variáveis secretas do ambiente.
 */
const SECRET_ENV = /(TOKEN|SECRET|API_?KEY|PASSWORD|PRIVATE)/i;
export function redactSecrets(text: string, env: Record<string, string | undefined> = {}): string {
  let out = text
    .replace(/bot\d{5,}:[A-Za-z0-9_-]{20,}/g, "bot***")
    .replace(/(apikey|api_key|signature|access_token|token)=([^&\s"']+)/gi, "$1=***")
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/g, "Bearer ***");
  for (const [k, v] of Object.entries(env)) {
    if (v && v.length >= 8 && SECRET_ENV.test(k)) out = out.split(v).join("***");
  }
  return out;
}

type LogLevel = "debug" | "info" | "warn" | "error";

interface LogFields {
  [key: string]: unknown;
}

function log(level: LogLevel, message: string, fields: LogFields = {}) {
  const entry = { ts: new Date().toISOString(), level, message, ...fields };
  const line = redactSecrets(JSON.stringify(entry), process.env);
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}

export const logger = {
  debug: (message: string, fields?: LogFields) => log("debug", message, fields),
  info: (message: string, fields?: LogFields) => log("info", message, fields),
  warn: (message: string, fields?: LogFields) => log("warn", message, fields),
  error: (message: string, fields?: LogFields) => log("error", message, fields),
};
