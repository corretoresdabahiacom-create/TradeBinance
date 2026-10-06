import type { MarketTrade } from "../../types/market-data";

export type TimeWindow =
  | { kind: "lastHours"; hours: number; now?: number }
  | { kind: "session"; sessionStartMs: number; sessionEndMs: number }
  | { kind: "custom"; fromMs: number; toMs: number };

/**
 * Filtra trades reais por uma janela temporal, sem nenhuma suposição sobre
 * dados fora do intervalo (não interpola, não completa lacunas). Função
 * pura — quem decide QUAIS trades existem é sempre a fonte real (buffer do
 * gateway, ou futuramente R2/D1); este módulo apenas seleciona um subconjunto.
 */
export function filterTradesByWindow(trades: MarketTrade[], window: TimeWindow): MarketTrade[] {
  let fromMs: number;
  let toMs: number;

  switch (window.kind) {
    case "lastHours": {
      const now = window.now ?? Date.now();
      fromMs = now - window.hours * 60 * 60 * 1000;
      toMs = now;
      break;
    }
    case "session":
      fromMs = window.sessionStartMs;
      toMs = window.sessionEndMs;
      break;
    case "custom":
      fromMs = window.fromMs;
      toMs = window.toMs;
      break;
  }

  if (fromMs > toMs) {
    throw new Error(`Janela de tempo inválida: início (${fromMs}) é depois do fim (${toMs}).`);
  }

  return trades.filter((t) => t.timestamp >= fromMs && t.timestamp <= toMs);
}
