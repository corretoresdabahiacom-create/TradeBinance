import { useEffect, useState } from "react";
import { apiRequest, errorText } from "../lib/api";
import { usePolling } from "../hooks/usePolling";
import type { BotEvent } from "../hooks/useBotEvents";
import { binanceNow, fmtCountdown, nextCandleBoundary, syncBinanceClock } from "../lib/binance-clock";
import { INTERVAL_MS, intervalLabel, type ChartInterval } from "../lib/chart-overlays";
import { HelpLink } from "../help/HelpContext";

export interface AutoEntryConfig {
  enabled: boolean;
  symbol: string;
  interval: ChartInterval;
  valueUsd: number;
  maxSlippagePct: number;
  exitAtClose: boolean;
  requireApproved: boolean;
}

interface AutoData {
  stage?: "armed" | "disarmed" | "preview" | "decision";
  interval?: string;
  entryAt?: number;
  direction?: "LONG" | "SHORT" | null;
  authorized?: boolean;
  entered?: boolean;
  reason?: string;
  result?: string;
  offsetMs?: number;
}

const hms = (t: number) => new Date(t).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const arrowText = (d: AutoData["direction"]) => (d === "LONG" ? "▲ COMPRA" : d === "SHORT" ? "▼ VENDA" : "sem seta");
const arrowColor = (d: AutoData["direction"]) => (d === "LONG" ? "var(--bullish)" : d === "SHORT" ? "var(--bearish)" : "var(--text-muted)");

/**
 * PROGRAMADOR DE ENTRADA pela seta (modo manual, conta demo). Ativado, o robô conta até o fim de cada vela; no último
 * instante roda a análise do aplicativo e, só se ela autorizar, entra na direção da seta na abertura da vela seguinte.
 * Repete a cada vela até você DESATIVAR. A contagem aqui é só a visão: quem decide e executa é o robô (Railway), no
 * relógio da Binance — mesmo com esta tela fechada.
 */
export function AutoEntryPanel({
  symbol,
  interval,
  valueUsd,
  tolerancePct,
  token,
  editable,
  blocked,
  paused,
}: {
  symbol: string;
  interval: ChartInterval;
  valueUsd: number;
  tolerancePct: number;
  token: string | null;
  editable: boolean;
  blocked: string | null;
  paused: boolean;
}) {
  const cfg = usePolling((signal) => apiRequest<{ config: AutoEntryConfig; updatedAt: number | null }>("/api/bot/auto-entry", { signal }), 5_000, []);
  const active = cfg.data?.config.enabled === true ? cfg.data.config : null;
  const evs = usePolling(
    (signal) => apiRequest<{ events: BotEvent[] }>("/api/bot/events", { signal, params: { limit: 30, hours: 24, types: "auto_entry" } }).then((b) => b.events),
    active ? 3_000 : 15_000,
    [active !== null]
  );
  const [exitAtClose, setExitAtClose] = useState(true);
  const [requireApproved, setRequireApproved] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => binanceNow());

  useEffect(() => {
    void syncBinanceClock();
    const t = setInterval(() => setNow(binanceNow()), 47);
    return () => clearInterval(t);
  }, []);

  const tf: ChartInterval = active?.interval ?? interval;
  const ms = INTERVAL_MS[tf];
  const boundary = nextCandleBoundary(now, ms);
  const left = boundary - now;
  const mine = (evs.data ?? []).filter((e) => e.symbol === (active?.symbol ?? symbol));
  const data = (e: BotEvent) => (e.data ?? {}) as AutoData;
  const preview = mine.find((e) => data(e).stage === "preview" && data(e).entryAt === boundary);
  const decisions = mine.filter((e) => data(e).stage === "decision").slice(0, 6);
  const armed = mine.find((e) => data(e).stage === "armed" || data(e).stage === "disarmed");
  const robotSawIt = active && armed && data(armed).stage === "armed" && armed.ts >= (cfg.data?.updatedAt ?? 0) - 5_000;

  const amountOk = Number.isFinite(valueUsd) && valueUsd >= 10;
  const tolOk = Number.isFinite(tolerancePct) && tolerancePct >= 0.01 && tolerancePct <= 5;
  const canArm = editable && !blocked && !!token && amountOk && tolOk && !busy;
  const why = !editable
    ? "Controle desligado no Worker (falta ADMIN_TOKEN)."
    : blocked
      ? blocked
      : !token
        ? "Destrave por 30 min (acima) para ativar."
        : !amountOk
          ? "Informe o Valor (USDT) na barra acima (mín. 10) — é o valor de cada entrada."
          : !tolOk
            ? "Tolerância entre 0,01% e 5%."
            : null;

  async function save(enabled: boolean) {
    if (!token) return;
    setBusy(true);
    setError(null);
    try {
      const config: AutoEntryConfig = enabled
        ? { enabled: true, symbol, interval, valueUsd, maxSlippagePct: tolerancePct, exitAtClose, requireApproved }
        : { ...(cfg.data?.config ?? { symbol, interval, valueUsd: 0, maxSlippagePct: 0.15, exitAtClose, requireApproved }), enabled: false };
      await apiRequest("/api/bot/auto-entry", { method: "PUT", token, body: { config } });
      cfg.refresh();
      evs.refresh();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  const pv = preview ? data(preview) : null;
  return (
    <section
      aria-label="Programador de entrada"
      style={{
        border: `1px solid ${active ? "var(--accent)" : "var(--border)"}`,
        borderRadius: "var(--radius)",
        padding: "8px 10px",
        display: "flex",
        flexDirection: "column",
        gap: 6,
        fontSize: 12,
      }}
    >
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <strong style={{ fontSize: 13, display: "inline-flex", gap: 6, alignItems: "center" }}>
          ⏱ Programador de entrada (pela seta) <HelpLink section="programador-entrada" label="Programador de entrada" />
        </strong>
        <span
          className="badge"
          style={{ color: active ? "var(--bullish)" : "var(--text-muted)", border: "1px solid currentColor", borderRadius: 999, padding: "1px 8px" }}
        >
          {active ? `● ATIVO · ${active.interval} · ${active.valueUsd.toFixed(2)} USDT` : "desativado"}
        </span>
      </div>

      <div style={{ display: "flex", alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
        <span
          aria-label="Contagem regressiva"
          style={{ fontVariantNumeric: "tabular-nums", fontSize: 26, fontWeight: 700, color: active ? (left < 10_000 ? "var(--bearish)" : "var(--text)") : "var(--text-muted)" }}
        >
          {fmtCountdown(left)}
        </span>
        <span style={{ color: "var(--text-muted)" }}>
          até o fim da vela de {intervalLabel(tf)} · {active ? "entra" : "entraria"} às <strong style={{ color: "var(--text)" }}>{hms(boundary)}</strong> se a análise autorizar
        </span>
      </div>

      {active && (
        <div>
          Seta agora:{" "}
          {pv ? (
            <>
              <strong style={{ color: arrowColor(pv.direction) }}>{arrowText(pv.direction)}</strong>
              <span style={{ color: "var(--text-muted)" }}>
                {" "}
                (prévia de {hms(preview!.ts)}{pv.direction ? (pv.authorized ? " · autorizada até agora" : " · não autorizada até agora") : ""}) — a decisão vale só no último instante.
              </span>
            </>
          ) : (
            <span style={{ color: "var(--text-muted)" }}>a prévia aparece ~20 s antes do fim da vela; a decisão final é no último instante.</span>
          )}
        </div>
      )}
      {active && active.interval !== interval && (
        <div style={{ color: "var(--text-muted)" }}>
          Programado em {active.interval} (o gráfico está em {interval}). Para trocar, desative e ative de novo com o gráfico no tempo desejado.
        </div>
      )}
      {active && paused && (
        <div role="alert" style={{ color: "var(--bearish)" }}>
          Robô PAUSADO: o programador conta, mas não entra até você clicar <strong>Iniciar robô</strong> (Robô e sinais).
        </div>
      )}
      {active && !robotSawIt && (
        <div style={{ color: "var(--text-muted)" }}>Esperando o robô confirmar (até ~10 s)…</div>
      )}

      {!active && (
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
          <label style={{ display: "inline-flex", gap: 4, alignItems: "center" }}>
            <input type="checkbox" checked={exitAtClose} onChange={(e) => setExitAtClose(e.target.checked)} />
            Sair no fim da vela
          </label>
          <label style={{ display: "inline-flex", gap: 4, alignItems: "center" }} title="Recomendado: só entra pela seta de estratégias que passaram no teste com histórico real da Binance.">
            <input type="checkbox" checked={requireApproved} onChange={(e) => setRequireApproved(e.target.checked)} />
            Só estratégias aprovadas no histórico
          </label>
        </div>
      )}

      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        {active ? (
          <button type="button" className="btn" onClick={() => void save(false)} disabled={busy || !token} style={{ fontWeight: 700, borderColor: "var(--bearish)", color: "var(--bearish)" }} title={token ? "Para de entrar pela seta." : "Destrave para desativar."}>
            {busy ? "Salvando…" : "■ Desativar programador"}
          </button>
        ) : (
          <button type="button" className="btn btn-primary" onClick={() => void save(true)} disabled={!canArm} title={why ?? `A cada vela de ${intervalLabel(interval)}, no fim da contagem, entra pela seta se a análise autorizar.`}>
            {busy ? "Salvando…" : `▶ Ativar programador (${interval})`}
          </button>
        )}
        <span style={{ color: "var(--text-muted)" }}>
          {active
            ? "Continua entrando a cada vela até você desativar. PARAR TUDO ou emergência também desativam."
            : `Cada entrada usa o Valor da barra acima${amountOk ? ` (${valueUsd.toFixed(2)} USDT)` : ""} e a tolerância de ${tolOk ? tolerancePct : "—"}%.`}
        </span>
      </div>
      {!active && why && <div style={{ color: "var(--text-muted)", fontSize: 11 }}>{why}</div>}
      {error && (
        <div role="alert" style={{ color: "var(--bearish)", fontSize: 11 }}>
          {error}
        </div>
      )}

      {decisions.length > 0 && (
        <div>
          <div style={{ color: "var(--text-muted)", marginBottom: 2 }}>Últimas decisões do robô:</div>
          <ul style={{ margin: 0, paddingLeft: 16, display: "flex", flexDirection: "column", gap: 2 }}>
            {decisions.map((e) => {
              const d = data(e);
              return (
                <li key={`${e.ts}-${d.entryAt}`}>
                  <span style={{ fontVariantNumeric: "tabular-nums" }}>{d.entryAt ? hms(d.entryAt) : hms(e.ts)}</span>{" "}
                  <strong style={{ color: d.entered ? arrowColor(d.direction) : "var(--text-muted)" }}>
                    {d.entered ? `ENTROU ${arrowText(d.direction)}` : d.direction ? `${arrowText(d.direction)} · não entrou` : "não entrou"}
                  </strong>{" "}
                  <span style={{ color: "var(--text-muted)" }}>
                    — {d.result ?? d.reason ?? e.message}
                    {typeof d.offsetMs === "number" && ` · decidiu ${d.offsetMs <= 0 ? `${-d.offsetMs} ms antes` : `${d.offsetMs} ms depois`} do fim da vela`}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      )}
      <div style={{ color: "var(--text-muted)", fontSize: 11 }}>
        Como funciona: no fim da contagem o robô lê a vela que está terminando e roda as estratégias do aplicativo com o preço daquele
        instante (a decisão sai dezenas de milissegundos antes do fechamento). Só entra se houver seta e ela for autorizada; o preço da
        decisão é comparado com o da execução (tolerância). Stop e alvo sempre colocados. Conta demo — nada garante lucro.
      </div>
    </section>
  );
}
