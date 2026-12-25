import { describe, expect, it } from "vitest";
import worker from "../index";
import { DEFAULT_AUTO_ENTRY, validateAutoEntry } from "../lib/auto-entry";
import { validateNewOrder } from "../lib/manual-orders";

const env = { INGEST_TOKEN: "ing", ADMIN_TOKEN: "adm", ALLOW_MEMORY_STORE: "true" };
let ip = 0;
const req = (path: string, init: RequestInit = {}) =>
  new Request(`https://w.test${path}`, { ...init, headers: { "CF-Connecting-IP": `10.31.0.${++ip}`, "Content-Type": "application/json", ...(init.headers as Record<string, string> | undefined) } });
const as = (t: string) => ({ Authorization: `Bearer ${t}` });
const setControl = (c: unknown) => worker.fetch(req("/api/bot/control", { method: "PUT", headers: as("adm"), body: JSON.stringify({ control: c }) }), env);
const putAuto = (config: unknown, token = "adm") => worker.fetch(req("/api/bot/auto-entry", { method: "PUT", headers: as(token), body: JSON.stringify({ config }) }), env);
const ctl = async () => (await (await worker.fetch(req("/api/bot/control", { headers: as("ing") }), env)).json()) as { autoEntry: unknown };
const on = { ...DEFAULT_AUTO_ENTRY, enabled: true, valueUsd: 200, interval: "5m" };

describe("programador de entrada pela seta", () => {
  it("valida: tempo 5m/15m/1h, valor mínimo para ativar, tolerância", () => {
    expect(validateAutoEntry(on).ok).toBe(true);
    expect(validateAutoEntry({ ...on, interval: "15m" }).ok).toBe(true);
    expect(validateAutoEntry({ ...on, interval: "4h" }).ok).toBe(false);
    expect(validateAutoEntry({ ...on, valueUsd: 0 }).ok).toBe(false); // ativar exige valor
    expect(validateAutoEntry({ ...on, enabled: false, valueUsd: 0 }).ok).toBe(true); // desativar sempre pode
    expect(validateAutoEntry({ ...on, maxSlippagePct: 9 }).ok).toBe(false);
    expect(validateAutoEntry({ ...on, symbol: "x;" }).ok).toBe(false);
  });

  it("entrada manual aceita o tempo de 5 minutos", () => {
    expect(validateNewOrder({ symbol: "BTCUSDT", direction: "LONG", valueUsd: 100, interval: "5m" }).ok).toBe(true);
  });

  it("só o ADMIN ativa; o robô recebe no controle; PARAR TUDO desliga e nada religa sozinho", async () => {
    await setControl({ halt: "none", disconnect: false, stopAll: false, mode: null });
    expect((await putAuto(on, "ing")).status).toBe(401);
    expect((await putAuto(on)).status).toBe(200);
    expect(await ctl()).toMatchObject({ autoEntry: { enabled: true, interval: "5m", valueUsd: 200 } });
    const pub = (await (await worker.fetch(req("/api/bot/auto-entry", { headers: as("ing") }), env)).json()) as { config: { enabled: boolean } };
    expect(pub.config.enabled).toBe(true);

    await setControl({ halt: "emergency", disconnect: true, stopAll: true, mode: null });
    expect((await ctl()).autoEntry).toBeNull();
    const after = (await (await worker.fetch(req("/api/bot/auto-entry", { headers: as("ing") }), env)).json()) as { config: { enabled: boolean } };
    expect(after.config.enabled).toBe(false); // desligado de vez
    // Com tudo parado não dá para ativar
    expect((await putAuto(on)).status).toBe(409);
    await setControl({ halt: "pause", disconnect: false, stopAll: false, mode: null });
    expect((await ctl()).autoEntry).toBeNull(); // religar não reativa
    expect((await putAuto(on)).status).toBe(200);
    expect((await putAuto({ ...on, enabled: false })).status).toBe(200);
    expect((await ctl()).autoEntry).toBeNull();
  });
});
