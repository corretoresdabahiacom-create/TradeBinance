/**
 * PROGRAMADOR DE ENTRADA pela seta (modo manual, só conta demo / Paper).
 *
 * Ligado, o robô faz uma contagem regressiva até o fim de cada vela do tempo escolhido (5m, 15m ou 1h). No último
 * instante antes de a vela fechar ele roda a análise do aplicativo com o preço daquele momento: se a análise apontar
 * uma seta (▲ compra ou ▼ venda) e autorizar, entra na direção da seta na abertura da vela seguinte. Sem seta, ou sem
 * autorização, não entra naquela vela — e espera a próxima contagem. Continua assim até o usuário DESATIVAR.
 *
 * Quem grava é só o painel com a senha de administrador (ADMIN_TOKEN); o robô lê junto com o controle.
 * PARAR TUDO e o botão de emergência desligam o programador (nada religa sozinho).
 */
export const AUTO_INTERVALS = ["5m", "15m", "1h"] as const;
export type AutoInterval = (typeof AUTO_INTERVALS)[number];

export interface AutoEntryConfig {
  enabled: boolean;
  symbol: string;
  interval: AutoInterval;
  /** Valor da posição em USDT a cada entrada (mín. 10). */
  valueUsd: number;
  /** Quanto o preço pode andar contra entre a decisão e a execução (%). */
  maxSlippagePct: number;
  /** Sai no fim da vela de entrada (2 s antes do fechamento). Desligado: só stop/alvo/tempo máximo. */
  exitAtClose: boolean;
  /** Só aceita a seta de estratégias APROVADAS no teste com histórico real (recomendado). */
  requireApproved: boolean;
}

export const DEFAULT_AUTO_ENTRY: AutoEntryConfig = {
  enabled: false,
  symbol: "BTCUSDT",
  interval: "5m",
  valueUsd: 0,
  maxSlippagePct: 0.15,
  exitAtClose: true,
  requireApproved: true,
};

export function validateAutoEntry(input: unknown): { ok: true; config: AutoEntryConfig } | { ok: false; error: string } {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return { ok: false, error: "Programador inválido." };
  const o = input as Record<string, unknown>;
  if (typeof o.enabled !== "boolean") return { ok: false, error: "enabled precisa ser true ou false." };
  if (typeof o.symbol !== "string" || !/^[A-Z0-9]{5,20}$/.test(o.symbol)) return { ok: false, error: "Símbolo inválido." };
  if (!AUTO_INTERVALS.includes(o.interval as AutoInterval)) return { ok: false, error: "O tempo precisa ser 5m, 15m ou 1h." };
  const value = o.valueUsd;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 10_000_000) return { ok: false, error: "Valor inválido." };
  if (o.enabled && value < 10) return { ok: false, error: "Informe o valor de cada entrada (mín. 10 USDT) para ativar." };
  const tol = o.maxSlippagePct;
  if (typeof tol !== "number" || !(tol >= 0.01 && tol <= 5)) return { ok: false, error: "Tolerância de preço precisa ficar entre 0,01% e 5%." };
  if (typeof o.exitAtClose !== "boolean" || typeof o.requireApproved !== "boolean") return { ok: false, error: "Opções inválidas." };
  return {
    ok: true,
    config: {
      enabled: o.enabled,
      symbol: o.symbol,
      interval: o.interval as AutoInterval,
      valueUsd: Math.round(value * 100) / 100,
      maxSlippagePct: tol,
      exitAtClose: o.exitAtClose,
      requireApproved: o.requireApproved,
    },
  };
}

export interface AutoEntryStore {
  get(): Promise<{ config: AutoEntryConfig; updatedAt: number | null }>;
  put(config: AutoEntryConfig, nowMs: number): Promise<void>;
}

const CREATE_SQL = "CREATE TABLE IF NOT EXISTS auto_entry (id INTEGER PRIMARY KEY CHECK (id = 1), json TEXT NOT NULL, updated_at INTEGER NOT NULL)";

export class D1AutoEntryStore implements AutoEntryStore {
  private ready = false;
  constructor(private readonly db: D1Database) {}

  private async ensure(): Promise<void> {
    if (this.ready) return;
    await this.db.prepare(CREATE_SQL).run();
    this.ready = true;
  }

  async get() {
    await this.ensure();
    const row = await this.db.prepare("SELECT json, updated_at FROM auto_entry WHERE id = 1").first<{ json: string; updated_at: number }>();
    if (!row) return { config: DEFAULT_AUTO_ENTRY, updatedAt: null };
    try {
      const v = validateAutoEntry(JSON.parse(row.json));
      return v.ok ? { config: v.config, updatedAt: row.updated_at } : { config: DEFAULT_AUTO_ENTRY, updatedAt: null };
    } catch {
      return { config: DEFAULT_AUTO_ENTRY, updatedAt: null };
    }
  }

  async put(config: AutoEntryConfig, nowMs: number) {
    await this.ensure();
    await this.db
      .prepare("INSERT INTO auto_entry (id, json, updated_at) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at")
      .bind(JSON.stringify(config), nowMs)
      .run();
  }
}

export class InMemoryAutoEntryStore implements AutoEntryStore {
  private value: { config: AutoEntryConfig; updatedAt: number | null } = { config: DEFAULT_AUTO_ENTRY, updatedAt: null };
  async get() {
    return this.value;
  }
  async put(config: AutoEntryConfig, nowMs: number) {
    this.value = { config, updatedAt: nowMs };
  }
}
