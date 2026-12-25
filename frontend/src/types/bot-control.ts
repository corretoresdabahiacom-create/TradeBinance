/** Controle do robô (mesmo formato do Worker e do connector). */
export type HaltMode = "none" | "pause" | "emergency";
export type TradingMode = "paper" | "testnet" | "live";
export const TRADING_MODES: TradingMode[] = ["paper", "testnet", "live"];

export interface ControlState {
  halt: HaltMode;
  disconnect: boolean;
  /** PARAR TUDO: fecha as posições do robô, larga a conta e para de ler candles e de enviar dados. */
  stopAll: boolean;
  /** Modo pedido no aplicativo; null = o do connector (TRADING_MODE). */
  mode: TradingMode | null;
}
export const DEFAULT_CONTROL: ControlState = { halt: "none", disconnect: false, stopAll: false, mode: null };

/** Aceita também o formato antigo (sem stopAll/mode) que um Worker não atualizado ainda devolve. */
export function normalizeControl(c: Partial<ControlState> & { halt: HaltMode; disconnect: boolean }): ControlState {
  return { halt: c.halt, disconnect: c.disconnect, stopAll: c.stopAll === true, mode: c.mode ?? null };
}

export const MODE_NAME: Record<TradingMode, string> = { paper: "Paper", testnet: "Testnet", live: "Real" };
export const MODE_HINT: Record<TradingMode, string> = {
  paper: "conta demo, dinheiro virtual, sem ordens",
  testnet: "ordens na rede de testes, dinheiro de mentira",
  live: "ordens com dinheiro real",
};

export type ControlLabel = { text: string; tone: "ok" | "warn" | "danger" };

export function describeControl(c: ControlState): ControlLabel {
  if (c.stopAll) return { text: "DESLIGADO — sem leitura de mercado, sem conta", tone: "danger" };
  if (c.disconnect) return { text: "Conta Binance desconectada", tone: "danger" };
  if (c.halt === "emergency") return { text: "EMERGÊNCIA — operações bloqueadas", tone: "danger" };
  if (c.halt === "pause") return { text: "Robô pausado — não opera até você usar Ligar", tone: "warn" };
  return { text: "Robô ligado", tone: "ok" };
}

/** Status que cada connector envia ao Worker (um por símbolo coletado). */
export type BotState = "running" | "paused" | "emergency" | "disconnected" | "stopped" | "collecting";
export interface LivePosition {
  symbol: string;
  direction: "LONG" | "SHORT";
  quantity: number;
  entryPrice: number;
  stop: number;
  target: number;
  interval: string;
  strategyId: string;
  openedAt: number;
}
export interface BotStatusRow {
  botId: string;
  mode: TradingMode | null;
  state: BotState;
  symbols: string[];
  intervals: string[];
  strategies: string[];
  openPositions: number;
  /** Ausente enquanto o Worker não for atualizado. */
  positions?: LivePosition[];
  startedAt: number | null;
  seenAt: number;
  /** Tempos medidos pelo connector (ms; slippage em %). */
  latency?: LatencyInfo | null;
  /** IAs com chave no Railway. Ausente = robô antigo. */
  ai?: AiStatus | null;
}

export interface AiStatus {
  names: string[];
  used: number;
  max: number;
  error: string | null;
  /** A Claude só desempata; usd = gasto do mês. Ausente = robô antigo. */
  claude?: { key: boolean; usd: number | null; limit: number } | null;
}

export interface LatencyStat {
  n: number;
  p50: number | null;
  p95: number | null;
  last: number | null;
}
export type LatencyInfo = Record<"signal" | "rest" | "order" | "stream" | "slippage", LatencyStat> & { exit?: LatencyStat; clockOffsetMs: number | null };

/** Sem aviso do connector por mais que isto = sem sinal de vida (ele avisa a cada ~30 s). */
export const BOT_STALE_MS = 120_000;

const STATE_TEXT: Record<BotState, string> = {
  running: "operando",
  paused: "pausado",
  emergency: "em emergência",
  disconnected: "conta desconectada",
  stopped: "parado",
  collecting: "só coletando dados (sem robô)",
};

export function ago(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 90) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 90) return `${m} min`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h} h` : `${Math.round(h / 24)} dias`;
}

export interface BotLine {
  key: string;
  /** "BTCUSDT · Paper · operando · 15m, 1h · 2 estratégias · 0 posições" */
  text: string;
  mode: TradingMode | null;
  tone: "ok" | "warn" | "danger" | "muted";
  /** "visto há 12s" ou "sem sinal de vida há 5 min". */
  seen: string;
  stale: boolean;
}

export function describeBots(bots: BotStatusRow[], now: number, control: ControlState | null): BotLine[] {
  return bots.map((b) => {
    const age = now - b.seenAt;
    // Parado de propósito não manda mais aviso: o último "parei" continua valendo.
    const stoppedOnPurpose = b.state === "stopped" && control?.stopAll === true;
    const stale = age > BOT_STALE_MS && !stoppedOnPurpose;
    const working = b.state !== "stopped" && b.state !== "collecting";
    // Operando: o símbolo já aparece na lista de ativos; parado/coletando: mostra qual coletor é.
    const parts: string[] = working ? [] : [b.botId];
    if (b.mode) parts.push(MODE_NAME[b.mode]);
    parts.push(STATE_TEXT[b.state]);
    if (working) {
      if (b.symbols.length) parts.push(b.symbols.join(", "));
      if (b.intervals.length) parts.push(b.intervals.join(", "));
      parts.push(`${b.strategies.length} ${b.strategies.length === 1 ? "estratégia" : "estratégias"}`);
      parts.push(`${b.openPositions} ${b.openPositions === 1 ? "posição" : "posições"}`);
    }
    const tone: BotLine["tone"] = stale
      ? "warn"
      : b.state === "running"
        ? "ok"
        : b.state === "paused" || b.state === "collecting"
          ? "warn"
          : b.state === "stopped"
            ? "muted"
            : "danger";
    return {
      key: b.botId,
      text: parts.join(" · "),
      mode: b.mode,
      tone,
      seen: stoppedOnPurpose ? `parou há ${ago(age)}` : stale ? `sem sinal de vida há ${ago(age)}` : `visto há ${ago(age)}`,
      stale,
    };
  });
}

/** O modo pedido no aplicativo é diferente do que o robô está rodando? */
export function modeMismatch(control: ControlState | null, bots: BotStatusRow[], now: number): { wanted: TradingMode; running: TradingMode | null } | null {
  if (!control?.mode || control.stopAll) return null;
  const live = bots.filter((b) => b.mode !== null && now - b.seenAt <= BOT_STALE_MS);
  if (live.length === 0) return null;
  const other = live.find((b) => b.mode !== control.mode);
  return other ? { wanted: control.mode, running: other.mode } : null;
}
