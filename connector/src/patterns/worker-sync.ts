import { logger } from "../logger";
import type { PatternOccurrence } from "./memory";
import { DEFAULT_SETTINGS, validateSettings, type BotSettings } from "./settings";

/**
 * Lê do Worker as configurações editadas no aplicativo. Se o Worker
 * estiver fora do ar, mantém a ÚLTIMA configuração válida (ou o padrão,
 * na primeira vez) — nunca fica sem configuração e nunca aplica uma
 * configuração inválida.
 */
export class SettingsSource {
  private current: BotSettings = DEFAULT_SETTINGS;
  private lastJson = JSON.stringify(DEFAULT_SETTINGS);
  private updatedAt: number | null = null;
  /** Já leu uma configuração válida do painel ao menos uma vez. */
  loaded = false;

  constructor(
    private readonly workerUrl: string,
    private readonly fetchImpl: typeof fetch = fetch,
    /** INGEST_TOKEN: o Worker aceita para leitura mesmo quando READ_TOKEN protege o painel. */
    private readonly token: string = ""
  ) {}

  get(): BotSettings {
    return this.current;
  }

  get lastUpdatedAt(): number | null {
    return this.updatedAt;
  }

  /** Busca a versão atual. Devolve true se mudou. */
  async refresh(): Promise<{ changed: boolean; errors?: string[] }> {
    try {
      const resp = await this.fetchImpl(`${this.workerUrl}/api/bot/settings`, {
        headers: this.token ? { Authorization: `Bearer ${this.token}` } : {},
        signal: AbortSignal.timeout(10_000),
      });
      if (!resp.ok) return { changed: false, errors: [`HTTP ${resp.status}`] };
      const body = (await resp.json()) as { settings?: unknown; updatedAt?: number | null };
      const v = validateSettings(body.settings);
      if (!v.ok) {
        logger.warn("Configuração do Worker inválida — mantendo a anterior", { errors: v.errors });
        return { changed: false, errors: v.errors };
      }
      const json = JSON.stringify(v.settings);
      this.loaded = true;
      this.updatedAt = typeof body.updatedAt === "number" ? body.updatedAt : null;
      if (json === this.lastJson) return { changed: false };
      this.current = v.settings;
      this.lastJson = json;
      return { changed: true };
    } catch (err) {
      return { changed: false, errors: [(err as Error).message] };
    }
  }
}

/** Formato enviado ao Worker para salvar no banco (sem o caminho candle a candle). */
export interface OccurrenceRow {
  symbol: string;
  interval: string;
  source: "candle" | "strategy";
  pattern: string;
  direction: "LONG" | "SHORT";
  signalTime: number;
  trend: string;
  rsi: string;
  volatility: string;
  volume: string;
  rangepos: string;
  funding: string;
  riskPct: number;
  /** Maior excursão a favor (R) antes do stop — basta para calcular o resultado de QUALQUER alvo. */
  mfeR: number;
  stopped: boolean;
  stopR: number;
  /** R no fechamento do último candle acompanhado (resultado se nem alvo nem stop). */
  endR: number;
  holdCandles: number;
}

export function toRow(o: PatternOccurrence): OccurrenceRow {
  return {
    symbol: o.symbol,
    interval: o.interval,
    source: o.source,
    pattern: o.pattern,
    direction: o.direction,
    signalTime: o.signalTime,
    ...o.buckets,
    riskPct: o.riskPct,
    mfeR: o.runningMfe[o.runningMfe.length - 1] ?? 0,
    stopped: o.stoppedAt !== null,
    stopR: o.stopR,
    endR: o.lastCloseR,
    holdCandles: o.runningMfe.length,
  } as OccurrenceRow;
}

/** Envia ocorrências encerradas ao Worker em lotes de 100 e devolve quantas eram novas no banco. Lança erro se algum lote falhar. */
export async function uploadOccurrences(
  workerUrl: string,
  token: string,
  occs: PatternOccurrence[],
  fetchImpl: typeof fetch = fetch
): Promise<number> {
  let inserted = 0;
  for (let i = 0; i < occs.length; i += 100) {
    const rows = occs.slice(i, i + 100).map(toRow);
    const resp = await fetchImpl(`${workerUrl}/api/ingest/pattern-occurrences`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ occurrences: rows }),
    });
    if (!resp.ok) throw new Error(`Worker recusou ocorrências: HTTP ${resp.status}`);
    inserted += ((await resp.json()) as { inserted: number }).inserted;
  }
  return inserted;
}
