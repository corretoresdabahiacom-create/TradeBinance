/**
 * Controle de emergência do robô, comandado pelo aplicativo.
 *
 *   halt = "none"      → opera normalmente
 *   halt = "pause"     → nenhuma entrada nova; posições abertas seguem protegidas e gerenciadas
 *   halt = "emergency" → nenhuma entrada nova E o robô fecha a mercado as posições que ELE abriu
 *   disconnect = true  → além de emergência, o robô para de usar a conta da Binance
 *                        (nenhuma chamada privada) até alguém religar
 *
 * Só o ADMIN_TOKEN muda isto. O estado fica no banco: sobrevive a
 * reinício do robô e vale mesmo com o computador desligado.
 *
 * CÓPIA FIEL do formato em connector/src/bot/control.ts (pacotes separados).
 */

export type HaltMode = "none" | "pause" | "emergency";
export const HALT_MODES: HaltMode[] = ["none", "pause", "emergency"];

export interface ControlState {
  halt: HaltMode;
  disconnect: boolean;
}

export const DEFAULT_CONTROL: ControlState = { halt: "none", disconnect: false };

export type ControlResult = { ok: true; control: ControlState } | { ok: false; errors: string[] };

export function validateControl(input: unknown): ControlResult {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return { ok: false, errors: ["Controle precisa ser um objeto."] };
  const o = input as Record<string, unknown>;
  const errors: string[] = [];
  if (!HALT_MODES.includes(o.halt as HaltMode)) errors.push("halt precisa ser none, pause ou emergency.");
  if (typeof o.disconnect !== "boolean") errors.push("disconnect precisa ser verdadeiro/falso.");
  if (errors.length) return { ok: false, errors };
  const disconnect = o.disconnect === true;
  // Desconectar implica emergência: nunca fica "desconectado mas operando".
  const halt = disconnect ? "emergency" : (o.halt as HaltMode);
  return { ok: true, control: { halt, disconnect } };
}

export interface ControlStore {
  get(): Promise<{ control: ControlState; updatedAt: number | null }>;
  put(control: ControlState, nowMs: number): Promise<void>;
}

const CREATE_SQL =
  "CREATE TABLE IF NOT EXISTS bot_control (id INTEGER PRIMARY KEY CHECK (id = 1), halt TEXT NOT NULL, disconnect INTEGER NOT NULL, updated_at INTEGER NOT NULL)";

/**
 * Cria a tabela sozinha se faltar (quem atualiza o Worker sem rodar o
 * schema.sql de novo não fica sem o botão de emergência).
 */
export class D1ControlStore implements ControlStore {
  private ready = false;
  constructor(private readonly db: D1Database) {}

  private async ensure(): Promise<void> {
    if (this.ready) return;
    await this.db.prepare(CREATE_SQL).run();
    this.ready = true;
  }

  async get() {
    await this.ensure();
    const row = await this.db
      .prepare("SELECT halt, disconnect, updated_at FROM bot_control WHERE id = 1")
      .first<{ halt: string; disconnect: number; updated_at: number }>();
    if (!row) return { control: DEFAULT_CONTROL, updatedAt: null };
    const v = validateControl({ halt: row.halt, disconnect: row.disconnect === 1 });
    return v.ok ? { control: v.control, updatedAt: row.updated_at } : { control: DEFAULT_CONTROL, updatedAt: null };
  }

  async put(control: ControlState, nowMs: number) {
    await this.ensure();
    await this.db
      .prepare(
        "INSERT INTO bot_control (id, halt, disconnect, updated_at) VALUES (1, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET halt = excluded.halt, disconnect = excluded.disconnect, updated_at = excluded.updated_at"
      )
      .bind(control.halt, control.disconnect ? 1 : 0, nowMs)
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
