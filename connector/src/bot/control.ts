import { logger } from "../logger";

/**
 * Lê do Worker o controle de emergência comandado pelo aplicativo.
 *
 * CÓPIA FIEL do trecho de worker/src/lib/bot-control.ts (pacotes separados);
 * um teste no Worker compara as duas cópias. Se o Worker estiver fora do ar,
 * mantém o ÚLTIMO estado válido (se estava em emergência, continua em
 * emergência) — nunca "esquece" um bloqueio por falha de rede.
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

export class ControlSource {
  private current: ControlState = DEFAULT_CONTROL;
  private updatedAt: number | null = null;

  constructor(
    private readonly workerUrl: string,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly token: string = ""
  ) {}

  get(): ControlState {
    return this.current;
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
      const body = (await resp.json()) as { control?: unknown; updatedAt?: number | null };
      const v = validateControl(body.control);
      if (!v.ok) {
        logger.warn("Controle do Worker inválido — mantendo o anterior", { errors: v.errors });
        return { changed: false, errors: v.errors };
      }
      this.updatedAt = typeof body.updatedAt === "number" ? body.updatedAt : null;
      const changed = v.control.halt !== this.current.halt || v.control.disconnect !== this.current.disconnect;
      this.current = v.control;
      return { changed };
    } catch (err) {
      return { changed: false, errors: [(err as Error).message] };
    }
  }
}
