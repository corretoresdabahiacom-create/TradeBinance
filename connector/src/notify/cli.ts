import { logger } from "../logger";
import { loadNotifyConfig, channelsOf } from "./config";
import { Notifier } from "./notifier";

/** npm run notify:test — manda um aviso de teste (laranja) e um de alerta (vermelho) pelos canais configurados. */
const cfg = loadNotifyConfig();
const channels = channelsOf(cfg);
if (channels.length === 0) {
  console.log("Nenhum canal configurado. Defina TELEGRAM_*, WHATSAPP_* e/ou VAPID_* (veja a Ajuda → Avisos).");
  process.exit(1);
}
const workerUrl = (process.env.WORKER_URL ?? "").replace(/\/+$/, "");
const token = process.env.INGEST_TOKEN ?? "";
const n = new Notifier(cfg, "paper", workerUrl && token ? { workerUrl, token } : null);
console.log(`Canais: ${channels.join(", ")}`);
for (const [level, title, body] of [
  ["signal", "🟠 TESTE — Sinal de compra — BTCUSDT 15m", "Este é só um teste do Robô Trader IA. Nenhuma operação foi feita."],
  ["real", "🔴 TESTE — Alerta do robô em CONTA REAL", "Este é só um teste do Robô Trader IA. Nenhuma operação foi feita."],
] as const) {
  const r = await n.dispatch({ level, title, body, tag: `teste-${level}-${Date.now()}` }, true);
  console.log(title, "→", JSON.stringify(r));
}
logger.info("Teste de avisos concluído");
process.exit(0);
