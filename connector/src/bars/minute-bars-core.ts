// ─────────────────────────────────────────────────────────────────────────
// BARRAS DE 1 MINUTO COM PERFIL DE VOLUME ("footprint").
//
// ESTE ARQUIVO EXISTE EM DUAS CÓPIAS IDÊNTICAS:
//   worker/src/engines/bars/minute-bars-core.ts
//   connector/src/bars/minute-bars-core.ts
// Um teste do Worker garante que as duas são iguais byte a byte. Edite
// uma e copie para a outra.
//
// Por quê: gravar cada negócio no D1 estoura a cota grátis (100 mil
// linhas/dia) em ~1 hora. O connector agrega os negócios reais em uma
// barra por minuto — preço de abertura/máxima/mínima/fechamento, volume
// agressor de compra e de venda, e o volume por faixa de preço — e o
// Worker grava ~1 linha por minuto. Nada é estimado: cada número é a soma
// exata dos negócios recebidos naquele minuto.
// ─────────────────────────────────────────────────────────────────────────

export const BAR_MS = 60_000;
/** Faixas de preço por barra (teto de segurança contra payload gigante). */
export const MAX_LEVELS_PER_BAR = 3000;

/** Volume em uma faixa de preço: p = preço da faixa (borda inferior), bv/sv = volume agressor compra/venda, bc/sc = nº de negócios. */
export interface BarLevel {
  p: number;
  bv: number;
  sv: number;
  bc: number;
  sc: number;
}

export interface MinuteBar {
  symbol: string;
  /** Início do minuto (epoch ms, múltiplo de 60 000). */
  minute: number;
  open: number;
  high: number;
  low: number;
  close: number;
  buyVolume: number;
  sellVolume: number;
  tradeCount: number;
  firstTradeId: string;
  lastTradeId: string;
  /** Horário do último negócio incluído (epoch ms). */
  lastTradeTs: number;
  /** Largura das faixas de preço de `levels`. */
  binSize: number;
  levels: BarLevel[];
}

export interface BarTradeInput {
  tradeId: string;
  price: number;
  quantity: number;
  timestamp: number;
  side: "buy" | "sell";
}

function decimalsOf(value: number): number {
  const s = value.toString();
  if (s.includes("e-")) return Number(s.split("e-")[1]);
  const dot = s.indexOf(".");
  return dot === -1 ? 0 : s.length - dot - 1;
}

/** Borda inferior da faixa de preço, sem erro de ponto flutuante. */
export function priceBin(price: number, binSize: number): number {
  if (!(binSize > 0)) throw new Error(`binSize deve ser positivo, recebido: ${binSize}`);
  const idx = Math.floor(price / binSize + 1e-9);
  return Number((idx * binSize).toFixed(decimalsOf(binSize)));
}

/**
 * Faixa de preço "redonda" (1, 2 ou 5 × 10^k) com ~0,002% do preço:
 * BTC a 65 000 → 1; ETH a 2 500 → 0,05; SOL a 150 → 0,002.
 */
export function autoBinSize(price: number): number {
  if (!(price > 0)) return 1;
  const raw = price * 0.00002;
  const exp = Math.floor(Math.log10(raw));
  const base = raw / 10 ** exp;
  const nice = base < 1.5 ? 1 : base < 3.5 ? 2 : base < 7.5 ? 5 : 10;
  return Number((nice * 10 ** exp).toPrecision(1));
}

function idLess(a: string, b: string): boolean {
  const x = Number(a);
  const y = Number(b);
  if (Number.isFinite(x) && Number.isFinite(y)) return x < y;
  return a < b;
}

/** Barra vazia para o minuto de `t`. */
export function newBar(symbol: string, t: BarTradeInput, binSize: number): MinuteBar {
  return {
    symbol,
    minute: Math.floor(t.timestamp / BAR_MS) * BAR_MS,
    open: t.price,
    high: t.price,
    low: t.price,
    close: t.price,
    buyVolume: 0,
    sellVolume: 0,
    tradeCount: 0,
    firstTradeId: t.tradeId,
    lastTradeId: t.tradeId,
    lastTradeTs: t.timestamp,
    binSize,
    levels: [],
  };
}

/**
 * Soma um negócio na barra do minuto dele. Aceita negócios fora de ordem
 * (ex.: recuperados por REST depois de uma falha): abertura e fechamento
 * seguem o id do negócio, não a ordem de chegada.
 */
export function addTradeToBar(bar: MinuteBar, t: BarTradeInput, levelIndex?: Map<number, BarLevel>): void {
  const isFirst = bar.tradeCount === 0;
  if (isFirst || idLess(t.tradeId, bar.firstTradeId)) {
    bar.firstTradeId = t.tradeId;
    bar.open = t.price;
  }
  if (isFirst || !idLess(t.tradeId, bar.lastTradeId)) {
    bar.lastTradeId = t.tradeId;
    bar.close = t.price;
    bar.lastTradeTs = t.timestamp;
  }
  if (isFirst || t.price > bar.high) bar.high = t.price;
  if (isFirst || t.price < bar.low) bar.low = t.price;
  bar.tradeCount += 1;
  if (t.side === "buy") bar.buyVolume += t.quantity;
  else bar.sellVolume += t.quantity;

  const p = priceBin(t.price, bar.binSize);
  let level = levelIndex?.get(p) ?? bar.levels.find((l) => l.p === p);
  if (!level) {
    level = { p, bv: 0, sv: 0, bc: 0, sc: 0 };
    bar.levels.push(level);
    levelIndex?.set(p, level);
  }
  if (t.side === "buy") {
    level.bv += t.quantity;
    level.bc += 1;
  } else {
    level.sv += t.quantity;
    level.sc += 1;
  }
}

/** Agrega negócios em barras de 1 minuto (ordenadas pelo minuto; faixas ordenadas por preço). */
export function aggregateTradesToBars(symbol: string, trades: BarTradeInput[], binSize: number): MinuteBar[] {
  const bars = new Map<number, { bar: MinuteBar; index: Map<number, BarLevel> }>();
  for (const t of trades) {
    const minute = Math.floor(t.timestamp / BAR_MS) * BAR_MS;
    let entry = bars.get(minute);
    if (!entry) {
      entry = { bar: newBar(symbol, t, binSize), index: new Map() };
      bars.set(minute, entry);
    }
    addTradeToBar(entry.bar, t, entry.index);
  }
  return [...bars.values()]
    .map((e) => {
      e.bar.levels.sort((a, b) => a.p - b.p);
      return e.bar;
    })
    .sort((a, b) => a.minute - b.minute);
}

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/**
 * Valida uma barra recebida pela rede. Qualquer inconsistência recusa a
 * barra inteira — nunca grava dado pela metade ou impossível.
 */
export function parseMinuteBar(raw: unknown, expectedSymbol: string, nowMs: number): MinuteBar | null {
  if (typeof raw !== "object" || raw === null) return null;
  const o = raw as Record<string, unknown>;
  if (o.symbol !== expectedSymbol) return null;
  if (!isNum(o.minute) || o.minute % BAR_MS !== 0 || o.minute > nowMs + 120_000 || o.minute < nowMs - 30 * 86_400_000) return null;
  for (const k of ["open", "high", "low", "close"]) if (!isNum(o[k]) || (o[k] as number) <= 0) return null;
  if (!isNum(o.buyVolume) || !isNum(o.sellVolume) || o.buyVolume < 0 || o.sellVolume < 0) return null;
  if (!isNum(o.tradeCount) || !Number.isInteger(o.tradeCount) || o.tradeCount < 1) return null;
  if (!isNum(o.lastTradeTs) || o.lastTradeTs < (o.minute as number) || o.lastTradeTs >= (o.minute as number) + BAR_MS) return null;
  if (!isNum(o.binSize) || o.binSize <= 0) return null;
  if (typeof o.firstTradeId !== "string" || typeof o.lastTradeId !== "string" || !o.firstTradeId || !o.lastTradeId) return null;
  if (o.firstTradeId.length > 40 || o.lastTradeId.length > 40) return null;
  const high = o.high as number;
  const low = o.low as number;
  if (low > high || (o.open as number) > high || (o.open as number) < low || (o.close as number) > high || (o.close as number) < low) return null;
  if (!Array.isArray(o.levels) || o.levels.length === 0 || o.levels.length > MAX_LEVELS_PER_BAR) return null;

  const levels: BarLevel[] = [];
  let bv = 0;
  let sv = 0;
  let count = 0;
  for (const l of o.levels as unknown[]) {
    if (typeof l !== "object" || l === null) return null;
    const x = l as Record<string, unknown>;
    if (!isNum(x.p) || !isNum(x.bv) || !isNum(x.sv) || !isNum(x.bc) || !isNum(x.sc)) return null;
    if (x.bv < 0 || x.sv < 0 || x.bc < 0 || x.sc < 0 || !Number.isInteger(x.bc) || !Number.isInteger(x.sc)) return null;
    // A faixa precisa caber entre a mínima e a máxima da barra.
    if (x.p > high || x.p + (o.binSize as number) <= low - 1e-9) return null;
    levels.push({ p: x.p, bv: x.bv, sv: x.sv, bc: x.bc, sc: x.sc });
    bv += x.bv;
    sv += x.sv;
    count += x.bc + x.sc;
  }
  const tol = (v: number) => Math.max(1e-9, Math.abs(v) * 1e-6);
  if (Math.abs(bv - (o.buyVolume as number)) > tol(bv) || Math.abs(sv - (o.sellVolume as number)) > tol(sv)) return null;
  if (count !== o.tradeCount) return null;
  levels.sort((a, b) => a.p - b.p);
  return {
    symbol: expectedSymbol,
    minute: o.minute as number,
    open: o.open as number,
    high,
    low,
    close: o.close as number,
    buyVolume: o.buyVolume as number,
    sellVolume: o.sellVolume as number,
    tradeCount: o.tradeCount as number,
    firstTradeId: o.firstTradeId,
    lastTradeId: o.lastTradeId,
    lastTradeTs: o.lastTradeTs as number,
    binSize: o.binSize as number,
    levels,
  };
}
