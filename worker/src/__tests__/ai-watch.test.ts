import { describe, expect, it } from "vitest";
import worker from "../index";

const env = { INGEST_TOKEN: "ing", ADMIN_TOKEN: "adm", READ_TOKEN: "ler", ALLOW_MEMORY_STORE: "true" };
let ip = 0;
const call = (path: string, token: string | null, method = "GET", body?: unknown) =>
  worker.fetch(
    new Request(`https://w.test${path}`, {
      method,
      headers: { "CF-Connecting-IP": `10.44.0.${++ip}`, "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    env
  );
const put = (enabled: unknown, interval: unknown, token: string | null = "adm") => call("/api/bot/ai-watch", token, "PUT", { config: { enabled, interval } });
const toBot = async () => ((await (await call("/api/bot/control", "ing")).json()) as { aiWatch: unknown }).aiWatch;
const control = (c: object) => call("/api/bot/control", "adm", "PUT", { control: { halt: "none", disconnect: false, stopAll: false, mode: null, ...c } });

describe("leitor de mercado com IA", () => {
  it("só o ADMIN liga (gasta dinheiro nas IAs) e a leitura respeita a senha", async () => {
    for (const t of [null, "ing", "ler"]) expect((await put(true, "15m", t)).status).toBe(401);
    expect((await call("/api/bot/ai-watch", null)).status).toBe(401);
    expect(await toBot()).toBeNull();
  });

  it("recusa formato errado; cada clique muda o horário e o robô recebe", async () => {
    expect((await put(true, "4h")).status).toBe(400);
    expect((await put("sim", "15m")).status).toBe(400);
    const before = Date.now();
    expect((await put(true, "15m")).status).toBe(200);
    const got = (await toBot()) as { interval: string; scanAt: number };
    expect(got.interval).toBe("15m");
    expect(got.scanAt).toBeGreaterThanOrEqual(before);
  });

  it("PARAR TUDO desliga e religar não liga de novo sozinho", async () => {
    await put(true, "1h");
    expect((await control({ stopAll: true, halt: "emergency", disconnect: true })).status).toBe(200);
    expect(await toBot()).toBeNull();
    expect((await put(true, "1h")).status).toBe(409);
    expect((await control({ halt: "pause" })).status).toBe(200);
    expect(await toBot()).toBeNull();
    expect((await put(true, "1h")).status).toBe(200); // pausado pode: só lê e avisa, não opera
    expect((await put(false, "1h")).status).toBe(200);
    expect(await toBot()).toBeNull();
  });
});
