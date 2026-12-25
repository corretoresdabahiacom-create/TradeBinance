import { describe, expect, it, vi } from "vitest";
import worker from "../index";
import { InMemoryManualOrderStore, validateNewOrder } from "../lib/manual-orders";

const env = { INGEST_TOKEN: "ing", ADMIN_TOKEN: "adm", ALLOW_MEMORY_STORE: "true" };
let ip = 0;
const req = (path: string, init: RequestInit = {}) =>
  new Request(`https://w.test${path}`, { ...init, headers: { "CF-Connecting-IP": `10.14.0.${++ip}`, "Content-Type": "application/json", ...(init.headers as Record<string, string> | undefined) } });
const as = (t: string) => ({ Authorization: `Bearer ${t}` });
const base = { symbol: "BTCUSDT", direction: "LONG", valueUsd: 200, interval: "15m" };

describe("operações agendadas e saída manual", () => {
  it("valida horário de entrada/saída e a ação de fechar", () => {
    const now = 1_000_000_000;
    expect(validateNewOrder({ ...base, executeAt: now + 60_000, exitAt: now + 960_000 }, now).ok).toBe(true);
    expect(validateNewOrder({ ...base, executeAt: now - 120_000 }, now).ok).toBe(false); // passou
    expect(validateNewOrder({ ...base, executeAt: now + 8 * 86_400_000 }, now).ok).toBe(false); // longe demais
    expect(validateNewOrder({ ...base, executeAt: now + 60_000, exitAt: now + 30_000 }, now).ok).toBe(false); // sai antes de entrar
    const close = validateNewOrder({ action: "close", symbol: "BTCUSDT" }, now);
    expect(close.ok && close.order.action).toBe("close");
    const sched = validateNewOrder({ ...base, executeAt: now + 60_000, refPrice: 65000 }, now);
    expect(sched.ok && sched.order.refPrice).toBeNull(); // agendada não usa preço do clique
  });

  it("entrega ao robô só a partir de 30 s antes do horário; vence 2 min depois", async () => {
    const s = new InMemoryManualOrderStore();
    const now = 5_000_000;
    const o = (await s.add({ action: "open", symbol: "BTCUSDT", direction: "SHORT", valueUsd: 100, interval: "1h", refPrice: null, maxSlippagePct: 0.15, executeAt: now + 600_000, exitAt: null }, now))!;
    expect(await s.pending(now)).toHaveLength(0);
    expect((await s.scheduled(now)).map((x) => x.id)).toEqual([o.id]);
    expect((await s.pending(now + 575_000)).map((x) => x.id)).toEqual([o.id]);
    expect(await s.pending(now + 600_000 + 121_000)).toHaveLength(0);
    expect((await s.recent(5))[0]).toMatchObject({ id: o.id, status: "rejected" });
  });

  it("lista colada: agenda tudo ou nada, mostra no painel, cancela e avisa o robô do próximo horário", async () => {
    vi.useFakeTimers();
    const t0 = Date.UTC(2026, 9, 7, 12, 0, 0);
    vi.setSystemTime(t0);
    try {
      const ok = await worker.fetch(
        req("/api/bot/paper-orders/batch", {
          method: "POST",
          headers: as("adm"),
          body: JSON.stringify({ orders: [{ ...base, executeAt: t0 + 900_000, exitAt: t0 + 1_800_000 }, { ...base, direction: "SHORT", executeAt: t0 + 3_600_000 }] }),
        }),
        env
      );
      expect(ok.status).toBe(200);
      expect(((await ok.json()) as { created: number }).created).toBe(2);
      const bad = await worker.fetch(req("/api/bot/paper-orders/batch", { method: "POST", headers: as("adm"), body: JSON.stringify({ orders: [{ ...base }] }) }), env);
      expect(bad.status).toBe(400); // sem horário
      expect((await worker.fetch(req("/api/bot/paper-orders/batch", { method: "POST", headers: as("ing"), body: JSON.stringify({ orders: [{ ...base, executeAt: t0 + 900_000 }] }) }), env)).status).toBe(401);
      const list = (await (await worker.fetch(req("/api/bot/paper-orders", { headers: as("adm") }), env)).json()) as { scheduled: Array<{ id: string; executeAt: number; exitAt: number | null }> };
      expect(list.scheduled.map((o) => o.executeAt)).toEqual([t0 + 900_000, t0 + 3_600_000]);
      expect(list.scheduled[0].exitAt).toBe(t0 + 1_800_000);
      const ctl = (await (await worker.fetch(req("/api/bot/control", { headers: as("ing") }), env)).json()) as { orders: unknown[]; nextOrderAt: number | null };
      expect(ctl.orders).toHaveLength(0);
      expect(ctl.nextOrderAt).toBe(t0 + 900_000);
      const cancel = await worker.fetch(req("/api/bot/paper-orders/cancel", { method: "POST", headers: as("adm"), body: JSON.stringify({ ids: [list.scheduled[1].id] }) }), env);
      expect(((await cancel.json()) as { cancelled: number }).cancelled).toBe(1);
      vi.setSystemTime(t0 + 890_000); // 10 s antes: o robô recebe
      const ctl2 = (await (await worker.fetch(req("/api/bot/control", { headers: as("ing") }), env)).json()) as { orders: Array<{ id: string; exitAt: number }> };
      expect(ctl2.orders.map((o) => o.id)).toEqual([list.scheduled[0].id]);
      // fechar posição manualmente
      const close = await worker.fetch(req("/api/bot/paper-order", { method: "POST", headers: as("adm"), body: JSON.stringify({ order: { action: "close", symbol: "BTCUSDT" } }) }), env);
      expect(close.status).toBe(200);
    } finally {
      vi.useRealTimers();
    }
  });
});
