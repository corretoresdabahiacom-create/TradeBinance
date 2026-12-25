export type IndicatorId = "trend" | "rsi" | "volatility" | "volume" | "rangepos" | "funding";
export const ALL_INDICATORS: IndicatorId[] = ["trend", "rsi", "volatility", "volume", "rangepos", "funding"];

/**
 * Configurações do robô EDITÁVEIS pelo aplicativo.
 *
 * Fronteira de segurança, de propósito: daqui só se mexe em COMO os
 * sinais são escolhidos (perfis, taxa mínima de acerto, indicadores,
 * estratégias ligadas). Modo (papel/testnet/real), risco por operação,
 * alavancagem, limite de perda diária e chaves de API continuam só nas
 * variáveis de ambiente do connector — uma senha de painel vazada nunca
 * consegue colocar o robô em dinheiro real nem aumentar o risco.
 *
 * CÓPIA FIEL de connector/src/patterns/settings.ts (o Worker e o
 * connector são pacotes separados). Um teste no Worker compara as duas
 * cópias byte a byte (fora este cabeçalho) para que nunca divirjam.
 */

export type ProfileId = "equilibrado" | "alta_assertividade";
export const PROFILE_IDS: ProfileId[] = ["equilibrado", "alta_assertividade"];

export const PROFILE_LABELS: Record<ProfileId, string> = {
  equilibrado: "Equilibrado (lucro esperado + acerto)",
  alta_assertividade: "Alta taxa de acerto (alvo curto)",
};

export interface PatternProfile {
  /** Alvo em múltiplos do risco (1R = distância até o stop). */
  targetR: number;
  /** Taxa mínima de acerto OBSERVADA da assinatura, em %. */
  minWinRatePct: number;
  /** Ocorrências já resolvidas exigidas antes de confiar na assinatura. */
  minSamples: number;
}

export type StrategyToggle =
  | "range_breakout"
  | "liquidity_sweep"
  | "funding_extreme"
  | "capitulation_reversal"
  | "volatility_squeeze"
  | "sr_candle"
  | "turtle_breakout";

export interface BotSettings {
  version: 1;
  patternMemory: {
    /** Gera sinais de entrada a partir de padrões repetidos. */
    enabled: boolean;
    /** Além de sinalizar, o robô OPERA esses sinais (se o modo permitir). */
    trade: boolean;
    activeProfile: ProfileId;
    indicators: IndicatorId[];
    /** Inclui os sinais das estratégias na memória (aprende com eles também). */
    learnFromStrategies: boolean;
  };
  profiles: Record<ProfileId, PatternProfile>;
  /** Estratégias clássicas ligadas (subconjunto das liberadas no .env). */
  strategies: StrategyToggle[];
  /** Como o robô opera. Só RESTRINGE (nunca aumenta o risco do .env). */
  operation: OperationSettings;
}

export interface OperationSettings {
  /** Valor máximo por operação em USDT. 0 = o robô NÃO abre posição (só sinaliza). */
  tradeValueUsd: number;
  /** Horário de operação (Brasília). Fora dele: nenhuma entrada nova; posições abertas continuam protegidas. */
  schedule: { enabled: boolean; start: string; end: string };
  /** Entrar com a vela em movimento — só em combinações aprovadas no teste com velas de 1 min reais. */
  earlyEntry: boolean;
  /** Modelo de risco do robô. */
  profile: RiskProfileId;
  /** No fim do horário, fecha as posições que o robô abriu (entradas manuais ficam com o stop). */
  closeAtEnd: boolean;
  /** Moedas que o robô opera. Vazio = as de BOT_SYMBOLS no Railway. */
  symbols: string[];
  /** Máximo que a Claude pode gastar por mês, em dólar. 0 = nunca consultar. */
  claudeMaxUsd: number;
}

export const MAX_CLAUDE_USD = 50;

/** Cada moeda a mais multiplica as leituras na Binance e no banco. */
export const MAX_SYMBOLS = 5;

export type RiskProfileId = "conservador" | "moderado" | "agressivo";

/** Limites de cada modelo. As variáveis do Railway continuam sendo o teto: vale sempre o mais apertado dos dois. */
export const RISK_PROFILES: Record<RiskProfileId, { riskPerTradePct: number; maxDailyLossPct: number; maxOpenPositions: number; maxTradesPerDay: number; cooldownMin: number }> = {
  conservador: { riskPerTradePct: 0.25, maxDailyLossPct: 1, maxOpenPositions: 1, maxTradesPerDay: 3, cooldownMin: 120 },
  moderado: { riskPerTradePct: 0.5, maxDailyLossPct: 2, maxOpenPositions: 2, maxTradesPerDay: 6, cooldownMin: 60 },
  agressivo: { riskPerTradePct: 1, maxDailyLossPct: 4, maxOpenPositions: 3, maxTradesPerDay: 12, cooldownMin: 30 },
};

export const DEFAULT_OPERATION: OperationSettings = {
  tradeValueUsd: 0,
  schedule: { enabled: false, start: "09:00", end: "18:00" },
  earlyEntry: false,
  profile: "moderado",
  closeAtEnd: false,
  symbols: [],
  claudeMaxUsd: 2,
};

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Minutos do dia em Brasília (UTC−3, sem horário de verão desde 2019). */
export function brasiliaMinutes(nowMs: number): number {
  const m = Math.floor(nowMs / 60_000) - 3 * 60;
  return ((m % 1440) + 1440) % 1440;
}

/** Dentro do horário? Aceita janela que vira a meia-noite (ex.: 22:00–02:00). */
export function insideSchedule(schedule: OperationSettings["schedule"], nowMs: number): boolean {
  if (!schedule.enabled) return true;
  const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  const now = brasiliaMinutes(nowMs);
  const a = toMin(schedule.start);
  const b = toMin(schedule.end);
  return a <= b ? now >= a && now < b : now >= a || now < b;
}

export const DEFAULT_SETTINGS: BotSettings = {
  version: 1,
  patternMemory: {
    enabled: true,
    trade: false,
    activeProfile: "equilibrado",
    indicators: ["trend", "volatility"],
    learnFromStrategies: true,
  },
  profiles: {
    equilibrado: { targetR: 1.0, minWinRatePct: 70, minSamples: 30 },
    alta_assertividade: { targetR: 0.75, minWinRatePct: 70, minSamples: 30 },
  },
  strategies: ["range_breakout", "liquidity_sweep", "funding_extreme", "capitulation_reversal", "volatility_squeeze", "sr_candle", "turtle_breakout"],
  operation: DEFAULT_OPERATION,
};

export const SETTINGS_LIMITS = {
  targetR: { min: 0.5, max: 5 },
  minWinRatePct: { min: 30, max: 99 },
  minSamples: { min: 10, max: 500 },
  maxIndicators: 4,
};

const STRATEGIES: StrategyToggle[] = DEFAULT_SETTINGS.strategies;

export type SettingsResult = { ok: true; settings: BotSettings } | { ok: false; errors: string[] };

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Valida e normaliza. Qualquer campo inválido reprova o conjunto inteiro (nunca aplica pela metade). */
export function validateSettings(input: unknown): SettingsResult {
  const errors: string[] = [];
  if (!isObj(input)) return { ok: false, errors: ["Configuração precisa ser um objeto."] };
  if (input.version !== 1) errors.push("version precisa ser 1.");

  const pm = input.patternMemory;
  let patternMemory = DEFAULT_SETTINGS.patternMemory;
  if (!isObj(pm)) errors.push("patternMemory ausente.");
  else {
    if (!Array.isArray(pm.indicators)) errors.push("patternMemory.indicators precisa ser uma lista.");
    const indicators = Array.isArray(pm.indicators) ? pm.indicators : [];
    const uniq = [...new Set(indicators)];
    if (!uniq.every((i): i is IndicatorId => ALL_INDICATORS.includes(i as IndicatorId))) errors.push("Indicador desconhecido.");
    if (uniq.length > SETTINGS_LIMITS.maxIndicators) {
      errors.push(`No máximo ${SETTINGS_LIMITS.maxIndicators} indicadores (cada um a mais divide a amostra de cada padrão).`);
    }
    if (!PROFILE_IDS.includes(pm.activeProfile as ProfileId)) errors.push("Perfil ativo inválido.");
    for (const k of ["enabled", "trade", "learnFromStrategies"] as const) {
      if (typeof pm[k] !== "boolean") errors.push(`patternMemory.${k} precisa ser verdadeiro/falso.`);
    }
    patternMemory = {
      enabled: pm.enabled === true,
      trade: pm.trade === true,
      activeProfile: pm.activeProfile as ProfileId,
      indicators: ALL_INDICATORS.filter((i) => uniq.includes(i)), // ordem canônica
      learnFromStrategies: pm.learnFromStrategies === true,
    };
  }

  const profiles = {} as Record<ProfileId, PatternProfile>;
  if (!isObj(input.profiles)) errors.push("profiles ausente.");
  for (const id of PROFILE_IDS) {
    const p = isObj(input.profiles) ? input.profiles[id] : undefined;
    if (!isObj(p)) {
      errors.push(`Perfil ${id} ausente.`);
      continue;
    }
    const { targetR, minWinRatePct, minSamples } = p;
    const L = SETTINGS_LIMITS;
    if (typeof targetR !== "number" || !(targetR >= L.targetR.min && targetR <= L.targetR.max)) {
      errors.push(`${id}: alvo deve ficar entre ${L.targetR.min}R e ${L.targetR.max}R.`);
    }
    if (typeof minWinRatePct !== "number" || !(minWinRatePct >= L.minWinRatePct.min && minWinRatePct <= L.minWinRatePct.max)) {
      errors.push(`${id}: acerto mínimo deve ficar entre ${L.minWinRatePct.min}% e ${L.minWinRatePct.max}%.`);
    }
    if (typeof minSamples !== "number" || !Number.isInteger(minSamples) || minSamples < L.minSamples.min || minSamples > L.minSamples.max) {
      errors.push(`${id}: amostra mínima deve ser inteira entre ${L.minSamples.min} e ${L.minSamples.max}.`);
    }
    profiles[id] = { targetR: targetR as number, minWinRatePct: minWinRatePct as number, minSamples: minSamples as number };
  }

  const strategies = Array.isArray(input.strategies) ? [...new Set(input.strategies)] : null;
  if (!strategies || !strategies.every((s) => STRATEGIES.includes(s as StrategyToggle))) errors.push("Lista de estratégias inválida.");

  // Configuração salva antes deste campo existir: vale o padrão (valor 0 = só sinaliza).
  let operation: OperationSettings = DEFAULT_OPERATION;
  const op = input.operation;
  if (op !== undefined) {
    if (!isObj(op)) errors.push("operation inválido.");
    else {
      const v = op.tradeValueUsd;
      if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 10_000_000) errors.push("Valor por operação deve ficar entre 0 e 10.000.000 USDT.");
      const sc = op.schedule;
      if (!isObj(sc) || typeof sc.enabled !== "boolean" || typeof sc.start !== "string" || typeof sc.end !== "string" || !HHMM.test(sc.start) || !HHMM.test(sc.end)) {
        errors.push("Horário de operação inválido (use HH:MM).");
      } else if (sc.start === sc.end) errors.push("Horário de início e fim não podem ser iguais.");
      if (typeof op.earlyEntry !== "boolean") errors.push("earlyEntry precisa ser verdadeiro/falso.");
      // Campos novos: configuração salva antes deles existirem continua valendo.
      const profile = op.profile ?? DEFAULT_OPERATION.profile;
      if (typeof profile !== "string" || !Object.hasOwn(RISK_PROFILES, profile)) errors.push("Modelo do robô inválido (conservador, moderado ou agressivo).");
      const closeAtEnd = op.closeAtEnd ?? false;
      if (typeof closeAtEnd !== "boolean") errors.push("closeAtEnd precisa ser verdadeiro/falso.");
      const symbols = op.symbols ?? [];
      const symbolsOk = Array.isArray(symbols) && symbols.length <= MAX_SYMBOLS && symbols.every((s) => typeof s === "string" && /^[A-Z0-9]{2,16}USDT$/.test(s));
      if (!symbolsOk) errors.push(`Moedas inválidas (até ${MAX_SYMBOLS}, no formato BTCUSDT).`);
      const claudeMaxUsd = op.claudeMaxUsd ?? DEFAULT_OPERATION.claudeMaxUsd;
      const claudeOk = typeof claudeMaxUsd === "number" && claudeMaxUsd >= 0 && claudeMaxUsd <= MAX_CLAUDE_USD;
      if (!claudeOk) errors.push(`O limite da Claude precisa ficar entre US$ 0 e US$ ${MAX_CLAUDE_USD} por mês.`);
      if (isObj(sc)) {
        operation = {
          tradeValueUsd: typeof v === "number" ? Math.round(v * 100) / 100 : 0,
          schedule: { enabled: sc.enabled === true, start: String(sc.start), end: String(sc.end) },
          earlyEntry: op.earlyEntry === true,
          profile: profile as RiskProfileId,
          closeAtEnd: closeAtEnd === true,
          claudeMaxUsd: claudeOk ? claudeMaxUsd : 0,
          symbols: symbolsOk ? [...new Set(symbols as string[])] : [],
        };
      }
    }
  }

  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    settings: {
      version: 1,
      patternMemory,
      profiles,
      strategies: STRATEGIES.filter((s) => strategies!.includes(s)),
      operation,
    },
  };
}

// ── Armazenamento (só no Worker) ─────────────────────────────────────────

export interface SettingsStore {
  get(): Promise<{ settings: BotSettings; updatedAt: number | null }>;
  put(settings: BotSettings, nowMs: number): Promise<void>;
}

/** Põe os números dos perfis dentro de SETTINGS_LIMITS (só para migrar configurações antigas). */
export function clampToLimits(raw: unknown): unknown {
  if (typeof raw !== "object" || raw === null) return raw;
  const o = structuredClone(raw) as { profiles?: Record<string, Record<string, unknown>> };
  for (const p of Object.values(o.profiles ?? {})) {
    if (typeof p !== "object" || p === null) continue;
    for (const k of ["targetR", "minWinRatePct", "minSamples"] as const) {
      const lim = SETTINGS_LIMITS[k];
      if (typeof p[k] === "number" && Number.isFinite(p[k])) p[k] = Math.min(lim.max, Math.max(lim.min, p[k] as number));
    }
  }
  return o;
}

export class D1SettingsStore implements SettingsStore {
  constructor(private readonly db: D1Database) {}
  async get() {
    const row = await this.db
      .prepare("SELECT settings_json, updated_at FROM bot_settings WHERE id = 1")
      .first<{ settings_json: string; updated_at: number }>();
    if (!row) return { settings: DEFAULT_SETTINGS, updatedAt: null };
    let parsed: unknown;
    try {
      parsed = JSON.parse(row.settings_json);
    } catch {
      return { settings: DEFAULT_SETTINGS, updatedAt: null }; // linha corrompida: volta ao padrão seguro
    }
    const v = validateSettings(parsed);
    if (v.ok) return { settings: v.settings, updatedAt: row.updated_at };
    // Configuração salva antes de um limite mudar (ex.: alvo mínimo 0,2 → 0,5):
    // ajusta os números para dentro dos limites em vez de voltar tudo ao padrão
    // (o que religaria estratégias que o usuário desligou).
    const migrated = validateSettings(clampToLimits(parsed));
    return migrated.ok ? { settings: migrated.settings, updatedAt: row.updated_at } : { settings: DEFAULT_SETTINGS, updatedAt: null };
  }
  async put(settings: BotSettings, nowMs: number) {
    await this.db
      .prepare(
        "INSERT INTO bot_settings (id, settings_json, updated_at) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET settings_json = excluded.settings_json, updated_at = excluded.updated_at"
      )
      .bind(JSON.stringify(settings), nowMs)
      .run();
  }
}

export class InMemorySettingsStore implements SettingsStore {
  private value: { settings: BotSettings; updatedAt: number | null } = { settings: DEFAULT_SETTINGS, updatedAt: null };
  async get() {
    return this.value;
  }
  async put(settings: BotSettings, nowMs: number) {
    this.value = { settings, updatedAt: nowMs };
  }
}
