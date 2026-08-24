import { useEffect, useRef, useState } from "react";
import type { GatewayDiagnostics } from "../types/market-data";

const WORKER_BASE_URL = import.meta.env.VITE_WORKER_URL ?? "http://localhost:8787";

function toWsUrl(httpBase: string, path: string): string {
  const url = new URL(path, httpBase);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.toString();
}

/**
 * Conecta ao endpoint real /ws do Market Data Gateway e mantém o estado de
 * diagnóstico atualizado. Não há nenhum fallback com dados simulados: se a
 * conexão cair, `connectionState` reflete isso explicitamente.
 */
export function useGatewayDiagnostics(symbol: string) {
  const [diagnostics, setDiagnostics] = useState<GatewayDiagnostics | null>(null);
  const [connectionState, setConnectionState] = useState<
    "connecting" | "open" | "closed" | "error"
  >("connecting");
  const socketRef = useRef<WebSocket | null>(null);

  useEffect(() => {
    let cancelled = false;

    const wsUrl = toWsUrl(WORKER_BASE_URL, `/api/gateway/${symbol}/ws`);
    setConnectionState("connecting");
    const socket = new WebSocket(wsUrl);
    socketRef.current = socket;

    socket.addEventListener("open", () => {
      if (!cancelled) setConnectionState("open");
    });

    socket.addEventListener("message", (event) => {
      if (cancelled) return;
      try {
        const payload = JSON.parse(event.data);
        if (payload.type === "diagnostics") {
          setDiagnostics(payload.data as GatewayDiagnostics);
        }
        // payload.type === "trade" pode ser tratado por outro hook/consumidor
        // futuramente (ex.: fita de tempo real) — fora do escopo da Etapa 2.
      } catch {
        // Mensagem não reconhecida é ignorada, nunca convertida em dado fictício.
      }
    });

    socket.addEventListener("close", () => {
      if (!cancelled) setConnectionState("closed");
    });

    socket.addEventListener("error", () => {
      if (!cancelled) setConnectionState("error");
    });

    return () => {
      cancelled = true;
      socket.close();
    };
  }, [symbol]);

  return { diagnostics, connectionState };
}
