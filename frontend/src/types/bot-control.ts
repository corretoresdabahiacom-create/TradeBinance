/** Controle de emergência (mesmo formato do Worker e do connector). */
export type HaltMode = "none" | "pause" | "emergency";
export interface ControlState {
  halt: HaltMode;
  disconnect: boolean;
}
export const DEFAULT_CONTROL: ControlState = { halt: "none", disconnect: false };

export type ControlLabel = { text: string; tone: "ok" | "warn" | "danger" };

export function describeControl(c: ControlState): ControlLabel {
  if (c.disconnect) return { text: "Conta Binance desconectada", tone: "danger" };
  if (c.halt === "emergency") return { text: "EMERGÊNCIA — operações bloqueadas", tone: "danger" };
  if (c.halt === "pause") return { text: "Robô pausado — sem entradas novas", tone: "warn" };
  return { text: "Robô liberado", tone: "ok" };
}
