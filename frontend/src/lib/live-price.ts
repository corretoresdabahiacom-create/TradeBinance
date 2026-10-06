import { useEffect, useState } from "react";

/**
 * Último preço REAL visto no gráfico (vem do WebSocket/REST da Binance). A entrada manual manda esse preço junto com o
 * pedido: se o mercado andar contra você além da tolerância até a ordem sair, o robô não entra.
 */
export interface LivePrice {
  symbol: string;
  price: number;
  at: number;
}

let current: LivePrice | null = null;
const listeners = new Set<(p: LivePrice | null) => void>();

export function setLivePrice(symbol: string, price: number, at = Date.now()): void {
  if (!(price > 0)) return;
  current = { symbol, price, at };
  for (const l of listeners) l(current);
}

export function getLivePrice(symbol: string, maxAgeMs = 5_000, now = Date.now()): number | null {
  return current && current.symbol === symbol && now - current.at <= maxAgeMs ? current.price : null;
}

/** Atualiza no máximo ~4×/s (suficiente para mostrar o preço no formulário sem redesenhar a tela inteira). */
export function useLivePrice(symbol: string): LivePrice | null {
  const [p, setP] = useState<LivePrice | null>(current && current.symbol === symbol ? current : null);
  useEffect(() => {
    let last = 0;
    let pending: ReturnType<typeof setTimeout> | undefined;
    const l = (v: LivePrice | null) => {
      if (!v || v.symbol !== symbol) return;
      const now = Date.now();
      if (now - last >= 250) {
        last = now;
        setP(v);
      } else if (!pending) {
        pending = setTimeout(() => {
          pending = undefined;
          last = Date.now();
          setP(current);
        }, 250);
      }
    };
    listeners.add(l);
    return () => {
      listeners.delete(l);
      if (pending) clearTimeout(pending);
    };
  }, [symbol]);
  return p;
}
