import { useCallback, useEffect, useState } from "react";
import { apiRequest, errorText } from "../lib/api";
import { normalizeControl, type BotStatusRow, type ControlState } from "../types/bot-control";
import { usePolling } from "./usePolling";

export type ControlSaveResult = { ok: true } | { ok: false; error: string };

/**
 * Lê o controle (e quais robôs estão trabalhando) a cada 15 s e envia mudanças (com a senha de
 * administrador, que só existe na memória desta aba). Depois de enviar,
 * mostra o novo estado na hora; o robô confirma em até ~10 s por um evento.
 */
export function useBotControl() {
  const [open, setOpen] = useState(false);
  const s = usePolling(
    (signal) => apiRequest<{ control: ControlState; updatedAt: number | null; editable: boolean; bots?: BotStatusRow[] }>("/api/bot/control", { signal }),
    open ? 5_000 : 15_000, // operação aberta: a lista ao vivo acompanha de perto
    [],
    true // o sinal da próxima vela precisa saber se o robô está vivo, mesmo com a aba escondida
  );
  useEffect(() => setOpen((s.data?.bots ?? []).some((b) => (b.positions ?? []).length > 0)), [s.data]);
  const [override, setOverride] = useState<{ control: ControlState; updatedAt: number } | null>(null);
  useEffect(() => setOverride(null), [s.data]);

  const save = useCallback(async (next: ControlState, adminToken: string): Promise<ControlSaveResult> => {
    try {
      const body = await apiRequest<{ control?: ControlState; updatedAt?: number }>("/api/bot/control", {
        method: "PUT",
        token: adminToken,
        body: { control: next },
      });
      if (!body.control || typeof body.updatedAt !== "number") return { ok: false, error: "O Worker não confirmou. Recarregue a página e confira." };
      setOverride({ control: normalizeControl(body.control), updatedAt: body.updatedAt });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: errorText(err) };
    }
  }, []);

  return {
    control: override?.control ?? (s.data?.control ? normalizeControl(s.data.control) : null),
    bots: s.data?.bots ?? [],
    updatedAt: override?.updatedAt ?? s.data?.updatedAt ?? null,
    editable: s.data?.editable ?? false,
    error: s.error,
    save,
  };
}
