import type { BotEvent } from "../hooks/useBotEvents";

export interface ChartCandle {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
  closed: boolean;
}

export type Dir = "LONG" | "SHORT";

/** Ponto no gráfico: entrada ou saída de uma operação do robô (ou manual). */
export interface TradeMarker {
  t: number;
  price: number;
  kind: "entry" | "exit";
  direction: Dir;
  manual: boolean;
  /** Saída: ganhou? */
  win?: boolean;
  label: string;
}

/** Faixa com entrada, stop e alvo: um sinal de "onde entrar" ou uma posição aberta. */
export interface TradeZone {
  kind: "signal" | "position";
  direction: Dir;
  entry: number;
  stop: number;
  target: number;
  t: number;
  label: string;
}

export interface Overlays {
  markers: TradeMarker[];
  zone: TradeZone | null;
  /** Sinal recente que o robô NÃO opera (não aprovado no backtest etc.): só informativo. */
  zoneNote: string | null;
}

export const INTERVAL_MS: Record<string, number> = { "5m": 300_000, "15m": 900_000, "1h": 3_600_000 };

/** Tempos gráficos do painel. */
export const CHART_INTERVALS = ["5m", "15m", "1h"] as const;
export type ChartInterval = (typeof CHART_INTERVALS)[number];
export const intervalLabel = (i: string) => (i === "5m" ? "5 min" : i === "1h" ? "1 hora" : "15 min");

const num = (v: unknown): number | null => {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
};
const obj = (v: unknown): Record<string, unknown> | null => (typeof v === "object" && v !== null ? (v as Record<string, unknown>) : null);
const dirOf = (v: unknown): Dir | null => (v === "LONG" || v === "SHORT" ? v : null);

/**
 * Junta o que o robô fez/viu (eventos reais) com as velas: entradas e saídas como marcadores, a posição aberta com stop e
 * alvo, e — se houver um sinal recente (até 2 velas) ainda sem entrada — a faixa "onde entrar". Nada é inventado.
 */
export function buildOverlays(events: BotEvent[], symbol: string, interval: string, candles: ChartCandle[], nowMs: number): Overlays {
  const ms = INTERVAL_MS[interval] ?? 900_000;
  const from = candles.length ? candles[0].t : 0;
  const to = candles.length ? candles[candles.length - 1].t + ms : 0;
  const mine = events.filter((e) => e.symbol === symbol);
  const markers: TradeMarker[] = [];
  for (const e of mine) {
    if (e.ts < from || e.ts > to) continue;
    const d = obj(e.data);
    if (e.type === "position_opened") {
      const pos = obj(d?.position);
      const price = num(pos?.entryPrice);
      const direction = dirOf(pos?.direction);
      if (price === null || !direction) continue;
      const manual = d?.manual === true;
      markers.push({ t: e.ts, price, kind: "entry", direction, manual, label: `${manual ? "Entrada manual" : "Entrada do robô"} ${direction} a ${price}` });
    } else if (e.type === "position_closed") {
      const price = num(d?.exitPrice);
      const direction = dirOf(d?.direction);
      const result = num(d?.resultUsd);
      if (price === null || !direction) continue;
      markers.push({ t: e.ts, price, kind: "exit", direction, manual: false, win: (result ?? 0) > 0, label: `Saída (${String(d?.exitReason ?? "")}) a ${price}: ${result === null ? "" : result.toFixed(2)} USDT` });
    }
  }
  markers.sort((a, b) => a.t - b.t);

  // Posição aberta agora = a abertura mais recente do símbolo sem fechamento depois.
  let zone: TradeZone | null = null;
  const latest = mine.find((e) => e.type === "position_opened" || e.type === "position_closed"); // eventos vêm do mais novo ao mais antigo
  if (latest?.type === "position_opened") {
    const pos = obj(obj(latest.data)?.position);
    const direction = dirOf(pos?.direction);
    const entry = num(pos?.entryPrice);
    const stop = num(pos?.stopTrigger);
    const target = num(pos?.targetTrigger);
    if (direction && entry !== null && stop !== null && target !== null) {
      zone = { kind: "position", direction, entry, stop, target, t: latest.ts, label: `Posição aberta ${direction}` };
    }
  }

  let zoneNote: string | null = null;
  // Pré-sinal da vela EM MOVIMENTO (ainda não fechou): mostra onde entraria antes do fechamento.
  if (!zone) {
    const pre = mine.find((e) => e.type === "pre_signal" && obj(e.data)?.interval === interval);
    const d = obj(pre?.data);
    const open = num(d?.candleOpenTime);
    if (pre && d && open !== null && nowMs < open + ms) {
      const direction = dirOf(d.direction);
      const entry = num(d.price) ?? num(d.entryReference);
      const stop = num(d.stopLoss);
      const target = num(d.takeProfit);
      if (direction && entry !== null && stop !== null && target !== null) {
        zone = { kind: "signal", direction, entry, stop, target, t: pre.ts, label: `Pré-sinal: ${direction} (vela em movimento)` };
        zoneNote = d.validated === true
          ? "Regra antecipada APROVADA no teste com velas de 1 min reais."
          : "Regra antecipada ainda NÃO aprovada no teste com velas de 1 min: só aviso, o robô não entra antes do fechamento.";
      }
    }
  }
  if (!zone) {
    const sig = mine.find((e) => e.type === "signal" && obj(obj(e.data)?.signal)?.interval === interval);
    if (sig && nowMs - sig.ts <= 2 * ms) {
      const s = obj(obj(sig.data)?.signal);
      const direction = dirOf(s?.direction);
      const entry = num(s?.entryReference);
      const stop = num(s?.stopLoss);
      const target = num(s?.takeProfit);
      const eligible = obj(sig.data)?.eligible === true;
      const enteredAfter = mine.some((e) => e.type === "position_opened" && e.ts >= sig.ts);
      if (direction && entry !== null && stop !== null && target !== null && !enteredAfter) {
        zone = { kind: "signal", direction, entry, stop, target, t: sig.ts, label: `Onde entrar: ${direction}` };
        if (!eligible) zoneNote = "Este sinal não passou no backtest de elegibilidade: o robô NÃO opera, é só informativo.";
      }
    }
  }
  return { markers, zone, zoneNote };
}
