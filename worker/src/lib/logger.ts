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
  const line = JSON.stringify(entry);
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
