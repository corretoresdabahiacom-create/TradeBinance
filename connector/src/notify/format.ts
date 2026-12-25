import type { BotEvent } from "../bot/events";

export type Level = "signal" | "real" | "critical";

export interface Notice {
  level: Level;
  title: string;
  body: string;
  /** Mesma tag = a notificação nova substitui a antiga no aparelho. */
  tag: string;
}

const nf = (d: number) => new Intl.NumberFormat("pt-BR", { minimumFractionDigits: d, maximumFractionDigits: d });
const price = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? nf(Math.abs(v) >= 100 ? 2 : Math.abs(v) >= 1 ? 4 : 6).format(v) : "—");

interface SignalData {
  strategyName?: string;
  /** Leitor de mercado: a regra que encontrou a entrada. */
  setupName?: string;
  direction?: "LONG" | "SHORT";
  symbol?: string;
  interval?: string;
  entryReference?: number;
  stopLoss?: number;
  takeProfit?: number;
  rewardRisk?: number;
  candleCloseTime?: number;
  metrics?: { winRatePct?: number; samples?: number };
}

export const ICON: Record<Level, string> = { signal: "🟠", real: "🔴", critical: "🔴" };

const MODE_LABEL = { paper: "PAPEL (simulado)", testnet: "TESTNET (dinheiro de teste)", live: "REAL (dinheiro real)" } as const;

/** Sinal novo → aviso. `validated` = passou no backtest/filtro; `auto` = o robô tenta operar sozinho. */
export function signalNotice(e: BotEvent, signal: SignalData, validated: boolean, auto: boolean | null): Notice {
  const side = signal.direction === "SHORT" ? "VENDA" : "COMPRA";
  const sym = signal.symbol ?? e.symbol;
  const lines = [
    `${ICON.signal} SINAL DE ${side}${validated ? "" : " (NÃO VALIDADO)"} — ${sym} ${signal.interval ?? ""}`.trim(),
    [signal.strategyName, signal.setupName].filter(Boolean).join(": "),
    `Entrada ref.: ${price(signal.entryReference)} · Stop: ${price(signal.stopLoss)} · Alvo: ${price(signal.takeProfit)}${typeof signal.rewardRisk === "number" ? ` (${nf(1).format(signal.rewardRisk)}R)` : ""}`,
  ];
  const m = signal.metrics;
  if (m && typeof m.winRatePct === "number" && typeof m.samples === "number") {
    lines.push(`Acerto histórico: ${nf(0).format(m.winRatePct)}% em ${m.samples} ocorrências`);
  }
  lines.push(`Modo: ${MODE_LABEL[e.mode]}`);
  if (e.data?.ai) {
    for (const o of (e.data.opinions ?? []) as Array<{ ai: string; reason: string }>) lines.push(`${o.ai}: ${o.reason}`);
    lines.push("Só aviso: o robô não opera este sinal.");
  } else if (e.mode === "paper") lines.push("Operação: só simulada. Nada foi enviado à Binance.");
  else if (auto === true) lines.push("Operação: o robô vai tentar entrar sozinho (sujeito às travas de risco).");
  else if (auto === false) lines.push("Operação: só aviso. Se quiser entrar, faça à mão na Binance.");
  lines.push("Não é recomendação de investimento.");
  const side2 = signal.direction ?? "x";
  return {
    level: "signal",
    title: lines[0],
    body: lines.slice(1).join("\n"),
    tag: `sig-${sym}-${signal.interval}-${side2}-${signal.candleCloseTime ?? e.ts}`,
  };
}

/** Texto único para canais sem título separado (Telegram/WhatsApp). */
export function plainText(n: Notice): string {
  return `${n.title}\n${n.body}`;
}

const REAL_TYPES = new Set(["position_opened", "position_closed", "protection_failed", "risk_halt", "control_applied", "bot_config_error", "reconciliation", "error"]);

/** Evento do robô em conta real (ou crítico em qualquer modo) → alerta vermelho. */
export function alertNotice(e: BotEvent): Notice | null {
  const critical = e.severity === "critical";
  if (!critical && !(e.mode === "live" && REAL_TYPES.has(e.type))) return null;
  // Em conta real, só o que importa: ruído (reconciliação/erros leves) fica de fora.
  if (!critical && (e.type === "error" || e.type === "reconciliation" || e.type === "risk_halt") && e.severity === "info") return null;
  const modeTxt = e.mode === "live" ? "CONTA REAL" : e.mode === "testnet" ? "testnet" : "papel";
  const title = `${ICON.real} ${critical ? "ALERTA CRÍTICO" : "Robô"} — ${modeTxt} · ${e.symbol}`;
  return {
    level: critical ? "critical" : "real",
    title,
    body: `${e.message}\nAbra o aplicativo para ver ou use EMERGÊNCIA para parar o robô.`,
    tag: `alert-${e.type}-${Math.floor(e.ts / 60_000)}`,
  };
}

export function absenceNotice(mode: string, halt: string, firstTime: boolean, since: number | null): Notice {
  const state =
    halt === "emergency" ? "Está em EMERGÊNCIA: nenhuma operação nova." : halt === "pause" ? "Está PAUSADO: sem entradas novas." : "Está LIBERADO e pode abrir e fechar operações.";
  const when = since ? ` (último acesso há ${Math.max(1, Math.round((Date.now() - since) / 60_000))} min)` : "";
  return {
    level: "real",
    title: `${ICON.real} ${firstTime ? "App fechado" : "Lembrete"} — o robô segue em CONTA REAL`,
    body: `Você saiu do aplicativo${when} e o robô continua ligado em dinheiro real. ${state}\nAbra o app para acompanhar ou para usar PAUSAR / EMERGÊNCIA.`,
    tag: "absence-real",
  };
}
