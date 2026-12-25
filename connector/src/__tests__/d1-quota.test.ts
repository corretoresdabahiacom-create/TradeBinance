import { afterEach, expect, it, vi } from "vitest";
import { TradingBot } from "../bot/bot";
import { EventReporter } from "../bot/events";

afterEach(() => vi.useRealTimers());

it("para de enviar padrões novos ao passar do teto do dia e volta no dia seguinte", async () => {
  vi.useFakeTimers({ now: Date.UTC(2026, 0, 1, 1) });
  const occ = { buckets: {}, runningMfe: [], stoppedAt: null };
  let posts = 0;
  const fetchImpl = async () => (posts++, new Response(JSON.stringify({ inserted: 5000 })));
  const bot = Object.assign(Object.create(TradingBot.prototype), {
    worker: { workerUrl: "", token: "", fetchImpl }, uploading: false, uploadAt: 0, uploadDay: 0, uploadedToday: 0,
    patterns: { drainDone: () => [occ], requeue: () => undefined },
  });
  for (let i = 0; i < 5; i++) {
    await bot.uploadPatternOccurrences();
    vi.advanceTimersByTime(31_000);
  }
  expect(posts).toBe(2);
  vi.advanceTimersByTime(86_400_000);
  await bot.uploadPatternOccurrences();
  expect(posts).toBe(3);
});

it("eventos: depois de uma falha espera 30 s, e nada se perde", async () => {
  vi.useFakeTimers();
  const sent: number[] = [];
  let ok = false;
  const r = new EventReporter("paper", "", "", (async (_u: string, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)).events.length);
    return new Response("{}", { status: ok ? 200 : 503 });
  }) as unknown as typeof fetch);
  r.emit("BTCUSDT", "signal", "info", "a");
  r.start();
  await vi.advanceTimersByTimeAsync(29_000);
  expect(sent).toEqual([1]);
  ok = true;
  await vi.advanceTimersByTimeAsync(10_000);
  expect(sent).toEqual([1, 1]);
  expect(r.pending()).toBe(0);
  r.stop();
});
