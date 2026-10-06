import { useEffect } from "react";
import { apiRequest } from "../lib/api";

/**
 * Avisa o Worker, a cada minuto, que o painel está aberto E visível. O robô
 * usa isso para saber se há alguém olhando: em conta real, com o app fechado
 * por alguns minutos, ele passa a mandar alertas vermelhos.
 */
export function usePresence(): void {
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | undefined;
    const beat = () => {
      if (document.hidden) return;
      apiRequest("/api/bot/presence", { method: "POST", body: {} }).catch(() => undefined);
    };
    beat();
    timer = setInterval(beat, 60_000);
    document.addEventListener("visibilitychange", beat);
    return () => {
      if (timer) clearInterval(timer);
      document.removeEventListener("visibilitychange", beat);
    };
  }, []);
}
