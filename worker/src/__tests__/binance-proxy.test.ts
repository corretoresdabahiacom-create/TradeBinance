import { afterEach, describe, expect, it, vi } from "vitest";
import worker from "../index";

const env = { INGEST_TOKEN: "ing", ADMIN_TOKEN: "adm", READ_TOKEN: "leitura", ALLOW_MEMORY_STORE: "true" };
let ip = 0;
const req = (path: string, token = "leitura") => new Request(`https://w.test${path}`, { headers: { "CF-Connecting-IP": `10.13.0.${++ip}`, Authorization: `Bearer ${token}` } });
const rows = [[1, "65000", "65100", "64900", "65050", "12", 900_000, "0", 10, "6", "0", "0"]];

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("ponte para as velas oficiais da Binance", () => {
  it("devolve exatamente o que a Binance devolveu e pede só o símbolo/tempo permitidos", async () => {
    const seen: string[] = [];
    const real = globalThis.fetch;
    vi.stubGlobal("fetch", (async (input: RequestInfo | URL, init?: RequestInit) => {
      const u = String(input);
      if (u.startsWith("https://fapi.binance.com/")) {
        seen.push(u);
        return new Response(JSON.stringify(rows), { status: 200 });
      }
      return real(input, init);
    }) as typeof fetch);
    const r = await worker.fetch(req("/api/binance/BTCUSDT/klines?interval=15m&limit=50"), env);
    expect(r.status).toBe(200);
    expect(r.headers.get("X-Source")).toBe("binance-fapi");
    expect(await r.json()).toEqual(rows);
    expect(seen[0]).toBe("https://fapi.binance.com/fapi/v1/klines?symbol=BTCUSDT&interval=15m&limit=50");
    expect((await worker.fetch(req("/api/binance/BTCUSDT/klines?interval=2h"), env)).status).toBe(400);
    expect((await worker.fetch(req("/api/binance/ETHUSDT/klines"), env)).status).toBe(400); // fora de ALLOWED_SYMBOLS
    expect((await worker.fetch(req("/api/binance/BTCUSDT/klines", "errada"), env)).status).toBe(401);
  });

  it("Binance fora do ar ou bloqueada: erro claro, nunca vela inventada", async () => {
    vi.stubGlobal("fetch", (async () => new Response("blocked", { status: 451 })) as unknown as typeof fetch);
    const r = await worker.fetch(req("/api/binance/BTCUSDT/klines"), env);
    expect(r.status).toBe(502);
    expect(((await r.json()) as { error: string }).error).toContain("451");
  });
});
