import type { ChartCandle } from "./chart-overlays";
import { benjaminiHochberg, meanPValue } from "./multiple-testing";

/**
 * CATALOGADOR por horário (5 min, 15 min ou 1 h) com velas REAIS da Binance.
 *
 * Para cada horário do dia (ex.: 14:15 em Brasília), olha o que aconteceu nos últimos N dias numa operação simples:
 * ENTRAR na abertura da vela e SAIR no fechamento da mesma vela, descontando taxas + slippage (padrão 0,14% ida e volta).
 *  - acerto COMPRA = % de dias em que comprar na abertura e vender no fechamento deu lucro LÍQUIDO;
 *  - acerto VENDA  = o mesmo para vender na abertura e recomprar no fechamento;
 *  - resultado médio líquido por operação (%).
 * Entra na lista só o horário com acerto ≥ mínimo, amostra ≥ mínima e resultado médio POSITIVO.
 * É estatística do passado: horário que "funcionou" pode ser acaso (muitos horários testados ⇒ alguns passam por sorte).
 */
export interface SlotStat {
  /** "HH:MM" em Brasília. */
  slot: string;
  minutes: number;
  n: number;
  longWinPct: number;
  shortWinPct: number;
  longAvgNetPct: number;
  shortAvgNetPct: number;
  direction: "LONG" | "SHORT" | null;
  winPct: number;
  avgNetPct: number;
  /** Aprovado E resiste à correção por todos os horários × direções testados (não parece sorte). */
  robust: boolean;
}

export interface CatalogParams {
  minWinPct: number;
  minSamples: number;
  /** Custo de ida e volta em % (taxas + slippage). */
  costPct: number;
}

export const DEFAULT_CATALOG: CatalogParams = { minWinPct: 60, minSamples: 10, costPct: 0.14 };

const BRT_OFFSET_MS = -3 * 3_600_000;

export function brtMinutes(ms: number): number {
  const m = Math.floor((ms + BRT_OFFSET_MS) / 60_000) % 1440;
  return (m + 1440) % 1440;
}

export const fmtSlot = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

export function catalogSlots(candles: ChartCandle[], p: CatalogParams = DEFAULT_CATALOG): SlotStat[] {
  const by = new Map<number, ChartCandle[]>();
  for (const c of candles) {
    if (!c.closed || !(c.o > 0)) continue;
    const k = brtMinutes(c.t);
    const arr = by.get(k);
    if (arr) arr.push(c);
    else by.set(k, [c]);
  }
  const out: SlotStat[] = [];
  /** Um teste por horário × direção com amostra suficiente. */
  const tests: Array<{ slot: SlotStat; direction: "LONG" | "SHORT"; p: number }> = [];
  for (const [minutes, cs] of [...by.entries()].sort((a, b) => a[0] - b[0])) {
    let lw = 0;
    let sw = 0;
    let ls = 0;
    let ss = 0;
    let sq = 0;
    for (const c of cs) {
      const move = ((c.c - c.o) / c.o) * 100;
      const ln = move - p.costPct;
      const sn = -move - p.costPct;
      if (ln > 0) lw++;
      if (sn > 0) sw++;
      ls += ln;
      ss += sn;
      sq += move * move;
    }
    const n = cs.length;
    const longWinPct = (lw / n) * 100;
    const shortWinPct = (sw / n) * 100;
    const longAvgNetPct = ls / n;
    const shortAvgNetPct = ss / n;
    let direction: SlotStat["direction"] = null;
    if (n >= p.minSamples) {
      const longOk = longWinPct >= p.minWinPct && longAvgNetPct > 0;
      const shortOk = shortWinPct >= p.minWinPct && shortAvgNetPct > 0;
      if (longOk && (!shortOk || longWinPct >= shortWinPct)) direction = "LONG";
      else if (shortOk) direction = "SHORT";
    }
    const stat: SlotStat = {
      slot: fmtSlot(minutes),
      minutes,
      n,
      longWinPct,
      shortWinPct,
      longAvgNetPct,
      shortAvgNetPct,
      direction,
      winPct: direction === "SHORT" ? shortWinPct : longWinPct,
      avgNetPct: direction === "SHORT" ? shortAvgNetPct : longAvgNetPct,
      robust: false,
    };
    out.push(stat);
    if (n >= p.minSamples && n > 1) {
      const mean = longAvgNetPct + p.costPct;
      const sd = Math.sqrt(Math.max(0, sq - n * mean * mean) / (n - 1));
      tests.push({ slot: stat, direction: "LONG", p: meanPValue(longAvgNetPct, sd, n) }, { slot: stat, direction: "SHORT", p: meanPValue(shortAvgNetPct, sd, n) });
    }
  }
  benjaminiHochberg(tests.map((t) => t.p)).forEach((ok, i) => {
    if (ok && tests[i].direction === tests[i].slot.direction) tests[i].slot.robust = true;
  });
  return out;
}

/**
 * PROVA DO CATÁLOGO: escolhe os horários só com os primeiros 60% dos dias e mede esses mesmos horários nos 40% seguintes,
 * que a escolha não viu. É a pergunta que importa: "se eu tivesse seguido a lista, teria funcionado?".
 */
export function catalogHoldout(candles: ChartCandle[], p: CatalogParams = DEFAULT_CATALOG): { slots: number; n: number; winPct: number; avgNetPct: number } | null {
  const closed = candles.filter((c) => c.closed && c.o > 0);
  if (closed.length === 0) return null;
  const split = closed[0].t + (closed[closed.length - 1].t - closed[0].t) * 0.6;
  const chosen = new Map(
    catalogSlots(closed.filter((c) => c.t < split), { ...p, minSamples: Math.ceil(p.minSamples * 0.6) })
      .filter((s) => s.direction)
      .map((s) => [s.minutes, s.direction])
  );
  const nets = closed.flatMap((c) => {
    const d = c.t >= split ? chosen.get(brtMinutes(c.t)) : undefined;
    return d ? [(((c.c - c.o) / c.o) * 100) * (d === "LONG" ? 1 : -1) - p.costPct] : [];
  });
  if (nets.length === 0) return null;
  return { slots: chosen.size, n: nets.length, winPct: (nets.filter((x) => x > 0).length / nets.length) * 100, avgNetPct: nets.reduce((a, x) => a + x, 0) / nets.length };
}

/** Linhas da lista: "DD/MM HH:MM;BTCUSDT;M15;COMPRA" — só os horários aprovados dentro do período pedido. */
export function buildList(stats: SlotStat[], opts: { onlyRobust?: boolean; date: string; from: string; to: string; interval: "5m" | "15m" | "1h"; symbol: string }): string[] {
  const [y, mo, d] = opts.date.split("-");
  const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  const a = toMin(opts.from);
  const b = toMin(opts.to);
  const tf = opts.interval === "5m" ? "M5" : opts.interval === "15m" ? "M15" : "H1";
  return stats
    .filter((s) => s.direction && (s.robust || !opts.onlyRobust) && s.minutes >= a && s.minutes <= b)
    .map((s) => `${d}/${mo}/${y} ${s.slot};${opts.symbol};${tf};${s.direction === "LONG" ? "COMPRA" : "VENDA"};${s.winPct.toFixed(0)}% (n=${s.n})`);
}

// ═══════════════════════════ lista colada → operações ═══════════════════════════

export interface ParsedOp {
  line: number;
  text: string;
  symbol: string;
  interval: "5m" | "15m" | "1h";
  direction: "LONG" | "SHORT";
  /** Horário de entrada (ms, horário de Brasília convertido). */
  executeAt: number;
}
export interface ParseResult {
  ops: ParsedOp[];
  errors: Array<{ line: number; text: string; error: string }>;
}

const DIR_BUY = /\b(COMPRA|COMPRAR|BUY|CALL|LONG|ALTA|UP)\b/i;
const DIR_SELL = /\b(VENDA|VENDER|SELL|PUT|SHORT|BAIXA|DOWN)\b/i;

/** Data/hora de Brasília → ms (UTC−3). */
export function brtToMs(y: number, mo: number, d: number, h: number, mi: number): number {
  return Date.UTC(y, mo - 1, d, h + 3, mi);
}

/**
 * Lê uma lista em formatos comuns de "lista de sinais": `M15;BTCUSDT;14:30;CALL`, `14:30 COMPRA 15m`,
 * `07/10 14:30;BTCUSDT;H1;VENDA`, `07/10/2026 09:15 - PUT - M15`. Sem data: o próximo horário (hoje ou amanhã).
 * O par padrão é BTC/USDT; o tempo padrão é o escolhido no agendador.
 */
export function parseList(text: string, defaults: { interval: "5m" | "15m" | "1h"; symbol: string }, nowMs: number): ParseResult {
  const ops: ParsedOp[] = [];
  const errors: ParseResult["errors"] = [];
  const nowBrt = new Date(nowMs + BRT_OFFSET_MS);
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith("#")) return;
    const time = line.match(/\b([01]?\d|2[0-3])[:hH]([0-5]\d)\b/);
    if (!time) return errors.push({ line: i + 1, text: line, error: "sem horário (HH:MM)" });
    const dir = DIR_BUY.test(line) ? "LONG" : DIR_SELL.test(line) ? "SHORT" : null;
    if (!dir) return errors.push({ line: i + 1, text: line, error: "sem direção (COMPRA/VENDA, CALL/PUT, LONG/SHORT)" });
    const tfm = line.match(/\b(M5|5M|5MIN|M15|15M|15MIN|H1|1H|M60|60M)\b/i);
    const interval: "5m" | "15m" | "1h" = tfm ? (/15/.test(tfm[1]) ? "15m" : /^(M5|5M|5MIN)$/i.test(tfm[1]) ? "5m" : "1h") : defaults.interval;
    const sym = line.toUpperCase().match(/\b([A-Z0-9]{2,10})\/?(USDT)\b/);
    const symbol = sym ? `${sym[1]}USDT` : defaults.symbol;
    const h = Number(time[1]);
    const mi = Number(time[2]);
    const step = interval === "5m" ? 5 : interval === "15m" ? 15 : 60;
    if ((h * 60 + mi) % step !== 0) return errors.push({ line: i + 1, text: line, error: `horário fora do início de vela de ${interval} (use ${interval === "5m" ? "minutos múltiplos de 5" : interval === "15m" ? ":00, :15, :30 ou :45" : ":00"})` });
    const dm = line.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/);
    let executeAt: number;
    if (dm) {
      const yRaw = dm[3] ? Number(dm[3]) : nowBrt.getUTCFullYear();
      const y = yRaw < 100 ? 2000 + yRaw : yRaw;
      executeAt = brtToMs(y, Number(dm[2]), Number(dm[1]), h, mi);
    } else {
      executeAt = brtToMs(nowBrt.getUTCFullYear(), nowBrt.getUTCMonth() + 1, nowBrt.getUTCDate(), h, mi);
      if (executeAt <= nowMs + 60_000) executeAt += 86_400_000; // já passou hoje: amanhã
    }
    if (executeAt <= nowMs + 30_000) return errors.push({ line: i + 1, text: line, error: "horário já passou" });
    if (executeAt > nowMs + 7 * 86_400_000) return errors.push({ line: i + 1, text: line, error: "mais de 7 dias à frente" });
    ops.push({ line: i + 1, text: line, symbol, interval, direction: dir, executeAt });
  });
  ops.sort((a, b) => a.executeAt - b.executeAt);
  return { ops, errors };
}

export const fmtBrt = (ms: number) => {
  const d = new Date(ms + BRT_OFFSET_MS);
  return `${String(d.getUTCDate()).padStart(2, "0")}/${String(d.getUTCMonth() + 1).padStart(2, "0")} ${fmtSlot(d.getUTCHours() * 60 + d.getUTCMinutes())}`;
};
