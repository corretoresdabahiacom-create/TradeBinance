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
  | "volatility_squeeze";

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
  strategies: ["range_breakout", "liquidity_sweep", "funding_extreme", "capitulation_reversal", "volatility_squeeze"],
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

  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    settings: {
      version: 1,
      patternMemory,
      profiles,
      strategies: STRATEGIES.filter((s) => strategies!.includes(s)),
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
