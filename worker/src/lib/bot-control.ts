/**
 * Controle do robô, comandado pelo aplicativo.
 *
 *   halt = "none"      → opera normalmente
 *   halt = "pause"     → nenhuma entrada nova; posições abertas seguem protegidas e gerenciadas
 *   halt = "emergency" → nenhuma entrada nova E o robô fecha a mercado as posições que ELE abriu
 *   disconnect = true  → além de emergência, o robô para de usar a conta da Binance
 *                        (nenhuma chamada privada) até alguém religar
 *   stopAll = true     → PARAR TUDO: além de desconectar, o robô para de ler candles e a coleta
 *                        deixa de ler o mercado e de enviar dados; só consulta este controle
 *                        (a cada ~10 s) para saber quando religar
 *   mode               → Paper / Testnet / Real escolhido no aplicativo (null = o do connector)
 *
 * Só o ADMIN_TOKEN muda isto. O estado fica no banco: sobrevive a
 * reinício do robô e vale mesmo com o computador desligado.
 *
 * CÓPIA FIEL do formato em connector/src/bot/control.ts (pacotes separados).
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

export interface ControlStore {
  get(): Promise<{ control: ControlState; updatedAt: number | null }>;
  put(control: ControlState, nowMs: number): Promise<void>;
}

const CREATE_SQL =
  "CREATE TABLE IF NOT EXISTS bot_control (id INTEGER PRIMARY KEY CHECK (id = 1), halt TEXT NOT NULL, disconnect INTEGER NOT NULL, updated_at INTEGER NOT NULL)";

/**
 * Cria a tabela sozinha se faltar e acrescenta as colunas novas (stop_all,
 * mode) em bancos criados por versões antigas — quem atualiza o Worker sem
 * rodar o schema.sql de novo não fica sem o botão.
 */
export class D1ControlStore implements ControlStore {
  private ready = false;
  constructor(private readonly db: D1Database) {}

  private async ensure(): Promise<void> {
    if (this.ready) return;
    await this.db.prepare(CREATE_SQL).run();
    const cols = await this.db.prepare("SELECT name FROM pragma_table_info('bot_control')").all<{ name: string }>();
    const have = new Set((cols.results ?? []).map((c) => c.name));
    if (!have.has("stop_all")) await this.db.prepare("ALTER TABLE bot_control ADD COLUMN stop_all INTEGER NOT NULL DEFAULT 0").run();
    if (!have.has("mode")) await this.db.prepare("ALTER TABLE bot_control ADD COLUMN mode TEXT").run();
    this.ready = true;
  }

  async get() {
    await this.ensure();
    const row = await this.db
      .prepare("SELECT halt, disconnect, stop_all, mode, updated_at FROM bot_control WHERE id = 1")
      .first<{ halt: string; disconnect: number; stop_all: number; mode: string | null; updated_at: number }>();
    if (!row) return { control: DEFAULT_CONTROL, updatedAt: null };
    const v = validateControl({ halt: row.halt, disconnect: row.disconnect === 1, stopAll: row.stop_all === 1, mode: row.mode });
    return v.ok ? { control: v.control, updatedAt: row.updated_at } : { control: DEFAULT_CONTROL, updatedAt: null };
  }

  async put(control: ControlState, nowMs: number) {
    await this.ensure();
    await this.db
      .prepare(
        "INSERT INTO bot_control (id, halt, disconnect, stop_all, mode, updated_at) VALUES (1, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET halt = excluded.halt, disconnect = excluded.disconnect, stop_all = excluded.stop_all, mode = excluded.mode, updated_at = excluded.updated_at"
      )
      .bind(control.halt, control.disconnect ? 1 : 0, control.stopAll ? 1 : 0, control.mode, nowMs)
      .run();
  }
}

export class InMemoryControlStore implements ControlStore {
  private value: { control: ControlState; updatedAt: number | null } = { control: DEFAULT_CONTROL, updatedAt: null };
  async get() {
    return this.value;
  }
  async put(control: ControlState, nowMs: number) {
    this.value = { control, updatedAt: nowMs };
  }
}
