import { parseAiWatch, type AiWatchConfig } from "../ai/watcher";
import { logger } from "../logger";

/**
 * Lê do Worker o controle do robô (pausa, emergência, desconectar, PARAR TUDO e modo) comandado pelo aplicativo.
 *
 * CÓPIA FIEL do trecho de worker/src/lib/bot-control.ts (pacotes separados);
 * um teste no Worker compara as duas cópias. Se o Worker estiver fora do ar,
 * mantém o ÚLTIMO estado válido (se estava em emergência, continua em
 * emergência) — nunca "esquece" um bloqueio por falha de rede.
 */

export type HaltMode = "none" | "pause" | "emergency";
export const HALT_MODES: HaltMode[] = ["none", "pause", "emergency"];

export type TradingModeName = "paper" | "testnet" | "live";
export const TRADING_MODES: TradingModeName[] = ["paper", "testnet", "live"];

export interface ControlState {
  halt: HaltMode;
  disconnect: boolean;
  /** PARAR TUDO: fecha as posições do robô, larga a conta e para de ler candles e de enviar dados. */
  stopAll: boolean;
  /** Modo escolhido no aplicativo; null = o modo do TRADING_MODE configurado no connector. */
  mode: TradingModeName | null;
}

export const DEFAULT_CONTROL: ControlState = { halt: "none", disconnect: false, stopAll: false, mode: null };

export type ControlResult = { ok: true; control: ControlState } | { ok: false; errors: string[] };

export function validateControl(input: unknown): ControlResult {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return { ok: false, errors: ["Controle precisa ser um objeto."] };
  const o = input as Record<string, unknown>;
  const errors: string[] = [];
  if (!HALT_MODES.includes(o.halt as HaltMode)) errors.push("halt precisa ser none, pause ou emergency.");
  if (typeof o.disconnect !== "boolean") errors.push("disconnect precisa ser verdadeiro/falso.");
  if (o.stopAll !== undefined && typeof o.stopAll !== "boolean") errors.push("stopAll precisa ser verdadeiro/falso.");
  if (o.mode !== undefined && o.mode !== null && !TRADING_MODES.includes(o.mode as TradingModeName)) errors.push("mode precisa ser paper, testnet, live ou nulo.");
  if (errors.length) return { ok: false, errors };
  const stopAll = o.stopAll === true;
  // Parar tudo implica desconectar, e desconectar implica emergência: nunca fica "parado mas operando".
  const disconnect = stopAll || o.disconnect === true;
  const halt = disconnect ? "emergency" : (o.halt as HaltMode);
  const mode = (o.mode ?? null) as TradingModeName | null;
  return { ok: true, control: { halt, disconnect, stopAll, mode } };
}

export class ControlSource {
  private current: ControlState = DEFAULT_CONTROL;
  private updatedAt: number | null = null;
  private orders: ManualOrderRequest[] = [];
  /** Última vez que alguém estava com o painel aberto (do Worker). */
  appSeenAt: number | null = null;
  /** Próxima operação agendada (ms): o robô consulta o painel um pouco antes, mesmo com o painel fechado. */
  nextOrderAt: number | null = null;
  /** Programador de entrada pela seta (null = desativado ou o Paper não pode operar). */
  autoEntry: AutoEntryRequest | null = null;

  /** Leitor de mercado com as IAs (null = desligado). */
  aiWatch: AiWatchConfig | null = null;

  constructor(
    private readonly workerUrl: string,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly token: string = ""
  ) {}

  get(): ControlState {
    return this.current;
  }

  /** Entradas manuais (conta demo) esperando o robô, vistas na última leitura. */
  pendingOrders(): ManualOrderRequest[] {
    return this.orders;
  }

  get lastUpdatedAt(): number | null {
    return this.updatedAt;
  }

  /** Busca o estado atual. `changed` = mudou desde a última leitura boa. */
  async refresh(): Promise<{ changed: boolean; errors?: string[] }> {
    try {
      const resp = await this.fetchImpl(`${this.workerUrl}/api/bot/control`, {
        headers: this.token ? { Authorization: `Bearer ${this.token}` } : {},
        signal: AbortSignal.timeout(10_000),
      });
      if (!resp.ok) return { changed: false, errors: [`HTTP ${resp.status}`] };
      const body = (await resp.json()) as { control?: unknown; updatedAt?: number | null; orders?: unknown; appSeenAt?: unknown; nextOrderAt?: unknown; autoEntry?: unknown; aiWatch?: unknown };
      const v = validateControl(body.control);
      if (!v.ok) {
        logger.warn("Controle do Worker inválido — mantendo o anterior", { errors: v.errors });
        return { changed: false, errors: v.errors };
      }
      this.orders = parseOrders(body.orders);
      this.autoEntry = parseAutoEntry(body.autoEntry);
      this.aiWatch = parseAiWatch(body.aiWatch);
      this.nextOrderAt = typeof body.nextOrderAt === "number" && Number.isFinite(body.nextOrderAt) ? body.nextOrderAt : null;
      this.appSeenAt = typeof body.appSeenAt === "number" && Number.isFinite(body.appSeenAt) ? body.appSeenAt : null;
      this.updatedAt = typeof body.updatedAt === "number" ? body.updatedAt : null;
      const cur = this.current;
      const changed = v.control.halt !== cur.halt || v.control.disconnect !== cur.disconnect || v.control.stopAll !== cur.stopAll || v.control.mode !== cur.mode;
      this.current = v.control;
      return { changed };
    } catch (err) {
      return { changed: false, errors: [(err as Error).message] };
    }
  }
}

/** Pedido de entrada manual na conta demo (formato de worker/src/lib/manual-orders.ts). */
export interface ManualOrderRequest {
  id: string;
  symbol: string;
  direction: "LONG" | "SHORT";
  valueUsd: number;
  interval: "5m" | "15m" | "1h";
  createdAt: number;
  /** Preço que você via na tela ao clicar (proteção contra o mercado andar durante o envio). */
  refPrice: number | null;
  /** Quanto o preço pode andar contra você desde o clique (%). */
  maxSlippagePct: number | null;
  /** "open" = entrar; "close" = fechar a posição do símbolo. */
  action: "open" | "close";
  /** Horário agendado (ms); null = agora. */
  executeAt: number | null;
  /** Horário de saída (ms); null = só stop/alvo/tempo máximo. */
  exitAt: number | null;
}

function parseOrders(raw: unknown): ManualOrderRequest[] {
  if (!Array.isArray(raw)) return [];
  const out: ManualOrderRequest[] = [];
  for (const r of raw.slice(0, 5)) {
    if (typeof r !== "object" || r === null) continue;
    const o = r as Record<string, unknown>;
    if (typeof o.id !== "string" || !/^[a-z0-9-]{8,40}$/.test(o.id)) continue;
    if (typeof o.symbol !== "string" || !/^[A-Z0-9]{5,20}$/.test(o.symbol)) continue;
    const action = o.action === "close" ? "close" : "open";
    if (o.direction !== "LONG" && o.direction !== "SHORT") continue;
    if (action === "open" && (typeof o.valueUsd !== "number" || !(o.valueUsd >= 10) || !Number.isFinite(o.valueUsd))) continue;
    if (o.interval !== "5m" && o.interval !== "15m" && o.interval !== "1h") continue;
    if (typeof o.createdAt !== "number") continue;
    const refPrice = typeof o.refPrice === "number" && o.refPrice > 0 && Number.isFinite(o.refPrice) ? o.refPrice : null;
    const maxSlippagePct = typeof o.maxSlippagePct === "number" && o.maxSlippagePct >= 0.01 && o.maxSlippagePct <= 5 ? o.maxSlippagePct : null;
    const executeAt = typeof o.executeAt === "number" && Number.isFinite(o.executeAt) ? o.executeAt : null;
    const exitAt = typeof o.exitAt === "number" && Number.isFinite(o.exitAt) ? o.exitAt : null;
    out.push({ id: o.id, symbol: o.symbol, direction: o.direction, valueUsd: Number(o.valueUsd) || 0, interval: o.interval, createdAt: o.createdAt, refPrice, maxSlippagePct, action, executeAt, exitAt });
  }
  return out;
}

/** Programador de entrada pela seta (formato de worker/src/lib/auto-entry.ts). */
export interface AutoEntryRequest {
  enabled: true;
  symbol: string;
  interval: "5m" | "15m" | "1h";
  valueUsd: number;
  maxSlippagePct: number;
  exitAtClose: boolean;
  requireApproved: boolean;
}

export function parseAutoEntry(raw: unknown): AutoEntryRequest | null {
  if (typeof raw !== "object" || raw === null) return null;
  const o = raw as Record<string, unknown>;
  if (o.enabled !== true) return null;
  if (typeof o.symbol !== "string" || !/^[A-Z0-9]{5,20}$/.test(o.symbol)) return null;
  if (o.interval !== "5m" && o.interval !== "15m" && o.interval !== "1h") return null;
  if (typeof o.valueUsd !== "number" || !Number.isFinite(o.valueUsd) || o.valueUsd < 10) return null;
  const tol = typeof o.maxSlippagePct === "number" && o.maxSlippagePct >= 0.01 && o.maxSlippagePct <= 5 ? o.maxSlippagePct : 0.15;
  return { enabled: true, symbol: o.symbol, interval: o.interval, valueUsd: o.valueUsd, maxSlippagePct: tol, exitAtClose: o.exitAtClose !== false, requireApproved: o.requireApproved !== false };
}
