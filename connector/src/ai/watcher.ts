import { INTERVAL_MS } from "../backtest/data";
import type { BotEventType, Severity } from "../bot/events";
import type { FuturesClient } from "../exchange/futures-client";
import { atrSeries, emaSeries, rsiSeries } from "../patterns/features";
import { closedCandlesOnly } from "../signals/indicators";
import { checkRiskDistance } from "../signals/risk-distance";
import { ALL_STRATEGIES, srCandle } from "../signals/strategies";
import { priceLevels } from "../signals/support-resistance";
import type { Candle, StrategySignal } from "../signals/types";
import { COST_PCT, scanMarket, type ScanRow } from "./market-scan";
import type { AiProvider } from "./providers";

export interface AiWatchConfig {
  interval: "15m" | "1h";
  /** Horário do último clique em "Ler o mercado agora". */
  scanAt: number;
}

export function parseAiWatch(raw: unknown): AiWatchConfig | null {
  const o = raw as { enabled?: unknown; interval?: unknown; scanAt?: unknown } | null;
  if (typeof o !== "object" || o === null || o.enabled !== true) return null;
  if (o.interval !== "15m" && o.interval !== "1h") return null;
  return { interval: o.interval, scanAt: typeof o.scanAt === "number" ? o.scanAt : 0 };
}

export interface Opinion {
  ai: string;
  decision: "COMPRA" | "VENDA" | "AGUARDAR";
  reason: string;
}

type Emit = (symbol: string, type: BotEventType, severity: Severity, message: string, data?: Record<string, unknown>) => unknown;

const WATCH = 8;
const RESCAN_MS = 6 * 3_600_000;
/** Espera a Binance fechar a vela antes de ler, e desiste se a vela já fechou há muito tempo. */
const SETTLE_MS = 3_000;
const LATE_MS = 5 * 60_000;
const HIGHER: Record<AiWatchConfig["interval"], string> = { "15m": "1h", "1h": "4h" };
/** Velas em suporte/resistência primeiro; depois as demais estratégias do robô. */
const SETUPS = [srCandle, ...ALL_STRATEGIES.filter((s) => s !== srCandle)];

const TRADER =
  "Você é um trader profissional de futuros da Binance, disciplinado e cético: a sua prioridade é não perder dinheiro. " +
  "Use SOMENTE os números recebidos, que são reais da Binance; nunca invente preço, notícia ou indicador. " +
  "Leia tendência (tempo atual e maior), suporte e resistência, modelo e posição da vela (martelo, martelo invertido, enforcado, estrela cadente, engolfo, harami, doji, estrelas), volume, RSI e espaço até o próximo nível. " +
  "Dê mais peso à tendência do que ao formato isolado da vela: em cripto, a maioria dos padrões de vela sozinhos não se mostrou útil. " +
  `Cada operação custa ${COST_PCT}% entre taxas e slippage. Responda em português, curto e direto.`;

const VERDICT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["decisao", "motivo"],
  properties: {
    decisao: { type: "string", enum: ["COMPRA", "VENDA", "AGUARDAR"] },
    motivo: { type: "string", description: "até 2 frases" },
  },
};

const PICK_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["resumo", "escolhas"],
  properties: {
    resumo: { type: "string", description: "como está o mercado, até 2 frases" },
    escolhas: {
      type: "array",
      description: `até ${WATCH} pares, do melhor para o pior`,
      items: { type: "object", additionalProperties: false, required: ["symbol", "motivo"], properties: { symbol: { type: "string" }, motivo: { type: "string" } } },
    },
  },
};

const clip = (v: unknown, n: number) => (typeof v === "string" ? v.trim().slice(0, n) : "");

export function parseVerdict(ai: string, raw: unknown): Opinion {
  const o = raw as { decisao?: unknown; motivo?: unknown } | null;
  const d = o?.decisao;
  if (d !== "COMPRA" && d !== "VENDA" && d !== "AGUARDAR") throw new Error("decisão fora do formato");
  return { ai, decision: d, reason: clip(o?.motivo, 400) };
}

/** Resumo numérico do gráfico para a IA: são as mesmas velas da tela da Binance, sem erro de leitura de imagem. */
export function describe(candles: Candle[]): Record<string, unknown> {
  const n = candles.length - 1;
  const closes = candles.map((c) => c.close);
  const p = (v: number) => Number(v.toPrecision(7));
  const atr = atrSeries(candles)[n];
  return {
    ema20: p(emaSeries(closes, 20)[n]),
    ema50: p(emaSeries(closes, 50)[n]),
    rsi14: Math.round(rsiSeries(candles)[n]),
    atr14: p(atr),
    suportes_resistencias: priceLevels(candles, atr).map((l) => ({ preco: p(l.price), toques: l.touches })),
    velas_da_mais_antiga_para_a_mais_nova: candles.slice(-40).map((c) => [p(c.open), p(c.high), p(c.low), p(c.close), Math.round(c.volume)]),
    formato_da_vela: "[abertura, máxima, mínima, fechamento, volume]",
  };
}

/**
 * LEITOR DE MERCADO: roda no Railway, com o painel aberto ou fechado. Varre a Binance Futures, escolhe os pares e, a
 * cada vela fechada, procura entradas neles. As regras acham a oportunidade; as IAs confirmam ou recusam. Sinal só sai
 * quando TODAS as que responderam concordam. Nunca envia ordem.
 *
 * Confirmados e recusados ficam gravados antes do resultado existir: é o que permite medir se as IAs ajudam.
 */
export class AiWatcher {
  private busy = false;
  private scannedFor: number | null = null;
  private scannedAt = 0;
  private lastCandle = 0;
  private interval: string | null = null;
  private watch: string[] = [];
  private day = "";
  private used = 0;

  constructor(
    private readonly market: FuturesClient,
    private readonly providers: AiProvider[],
    private readonly maxPerDay = 40
  ) {}

  /** Chamado a cada poucos segundos. Uma leitura por vez; erro nunca derruba o connector. */
  async tick(cfg: AiWatchConfig | null, emit: Emit): Promise<void> {
    if (this.busy) return;
    if (!cfg) {
      this.scannedFor = null;
      return;
    }
    this.busy = true;
    try {
      const now = this.market.serverNow();
      if (this.scannedFor !== cfg.scanAt || this.interval !== cfg.interval || now - this.scannedAt > RESCAN_MS) {
        this.scannedFor = cfg.scanAt;
        this.interval = cfg.interval;
        this.scannedAt = now;
        await this.scan(cfg.interval, emit);
      }
      const ms = INTERVAL_MS[cfg.interval];
      const boundary = Math.floor(this.market.serverNow() / ms) * ms;
      const age = this.market.serverNow() - boundary;
      if (boundary !== this.lastCandle && age >= SETTLE_MS) {
        this.lastCandle = boundary;
        if (age < LATE_MS && this.watch.length > 0) {
          // Todos ao mesmo tempo: em fila, o último par seria avisado minutos depois do fechamento.
          const res = await Promise.allSettled(this.watch.map((symbol) => this.read(symbol, cfg.interval, boundary, emit)));
          const failed = res.flatMap((r, i) => (r.status === "rejected" ? [`${this.watch[i]}: ${(r.reason as Error).message}`] : []));
          const found = res.filter((r) => r.status === "fulfilled" && r.value).length;
          emit(this.watch[0], "ai_candle", "info", `Vela de ${cfg.interval} lida em ${this.watch.length - failed.length} de ${this.watch.length} pares: ${found} oportunidade(s) pelas regras.`, {
            found,
            errors: failed,
          });
        }
      }
    } catch (err) {
      emit("BTCUSDT", "error", "warning", `Leitor de mercado: ${(err as Error).message}`);
    } finally {
      this.busy = false;
    }
  }

  /** Reserva uma análise no teto diário (cada uma custa dinheiro nas contas das IAs). */
  private allow(): boolean {
    const d = new Date().toISOString().slice(0, 10);
    if (d !== this.day) {
      this.day = d;
      this.used = 0;
    }
    if (this.used >= this.maxPerDay) return false;
    this.used++;
    return true;
  }

  private async askAll<T>(user: string, schema: Record<string, unknown>, parse: (ai: string, raw: unknown) => T): Promise<{ answers: T[]; errors: string[] }> {
    if (this.providers.length === 0) return { answers: [], errors: [] };
    if (!this.allow()) return { answers: [], errors: [`teto de ${this.maxPerDay} análises por dia atingido`] };
    const res = await Promise.allSettled(this.providers.map(async (p) => parse(p.name, await p.ask(TRADER, user, schema))));
    return {
      answers: res.flatMap((x) => (x.status === "fulfilled" ? [x.value] : [])),
      errors: res.flatMap((x, i) => (x.status === "rejected" ? [`${this.providers[i].name}: ${(x.reason as Error).message}`.slice(0, 220)] : [])),
    };
  }

  private async scan(interval: string, emit: Emit): Promise<void> {
    const rows = await scanMarket(this.market, interval);
    const known = new Set(rows.map((r) => r.symbol));
    const { answers, errors } = await this.askAll(
      `Tempo gráfico: ${interval}. Escolha os pares com melhores condições para operar agora (tendência clara, custo baixo frente ao movimento, liquidez, espaço até o próximo nível). Só pares desta lista:\n${JSON.stringify(rows.slice(0, 20))}`,
      PICK_SCHEMA,
      (ai, raw) => {
        const o = raw as { resumo?: unknown; escolhas?: Array<{ symbol?: unknown; motivo?: unknown }> } | null;
        if (!Array.isArray(o?.escolhas)) throw new Error("escolhas fora do formato");
        const picks = o.escolhas.filter((e) => typeof e?.symbol === "string" && known.has(e.symbol)).slice(0, WATCH);
        return { ai, summary: clip(o.resumo, 400), picks: picks.map((e) => ({ symbol: e.symbol as string, reason: clip(e.motivo, 200) })) };
      }
    );
    const votes = (s: string) => answers.filter((a) => a.picks.some((p) => p.symbol === s)).length;
    // Mais votos primeiro; empate (ou sem IA) pela nota.
    this.watch = [...rows].sort((a, b) => votes(b.symbol) - votes(a.symbol) || b.score - a.score).slice(0, WATCH).map((r) => r.symbol);
    const pairs = this.watch.map((s) => {
      const row = rows.find((r) => r.symbol === s) as ScanRow;
      return { ...row, reasons: answers.flatMap((a) => a.picks.filter((p) => p.symbol === s).map((p) => ({ ai: a.ai, reason: p.reason }))) };
    });
    emit(this.watch[0] ?? "BTCUSDT", "ai_scan", "info", `Leitura do mercado (${interval}): ${rows.length} pares analisados, ${this.watch.length} em observação.`, {
      interval,
      analysed: rows.length,
      pairs,
      summaries: answers.map((a) => ({ ai: a.ai, summary: a.summary })),
      ais: this.providers.map((p) => `${p.name} (${p.model})`),
      errors,
      used: this.used,
      maxPerDay: this.maxPerDay,
    });
  }

  private async read(symbol: string, interval: AiWatchConfig["interval"], boundary: number, emit: Emit): Promise<boolean> {
    const candles = closedCandlesOnly(await this.market.klines(symbol, interval, 300), this.market.serverNow());
    const last = candles[candles.length - 1];
    if (!last || last.openTime !== boundary - INTERVAL_MS[interval]) throw new Error("a Binance ainda não entregou a vela fechada"); // a vela que acabou de fechar ainda não chegou
    const { lastFundingRate: fundingRate } = await this.market.premiumIndex(symbol);
    let signal: StrategySignal | null = null;
    for (const s of SETUPS) {
      const hit = candles.length >= s.lookback ? s.detect(candles.slice(-s.lookback), { symbol, interval, fundingRate }) : null;
      if (hit && checkRiskDistance(hit.direction, hit.entryReference, hit.stopLoss, hit.takeProfit).ok) {
        signal = hit;
        break;
      }
    }
    if (!signal) return false;

    const higher = closedCandlesOnly(await this.market.klines(symbol, HIGHER[interval], 200), this.market.serverNow());
    const { answers, errors } = await this.askAll(
      `Par ${symbol}, tempo ${interval}. As regras encontraram: ${signal.strategyName}, ${signal.direction === "LONG" ? "COMPRA" : "VENDA"}.\n` +
        `Motivos: ${signal.reasons.join(" ")}\nEntrada ${signal.entryReference}, stop ${signal.stopLoss}, alvo ${signal.takeProfit}. Funding ${fundingRate}.\n` +
        `Vale entrar na próxima vela? Responda a direção se concordar, ou AGUARDAR se houver dúvida.\n` +
        `Gráfico ${interval}: ${JSON.stringify(describe(candles))}\nGráfico ${HIGHER[interval]}: ${JSON.stringify(describe(higher))}`,
      VERDICT_SCHEMA,
      parseVerdict
    );
    const want = signal.direction === "LONG" ? "COMPRA" : "VENDA";
    const heard = answers.length > 0;
    const confirmed = answers.every((a) => a.decision === want);
    // Sem resposta de IA não há confirmação nem recusa: não vira sinal das IAs nem entra na medição delas.
    if (!heard) {
      emit(symbol, "ai_read", "info", `${symbol}: ${signal.strategyName} (${want}) sem avaliação das IAs${errors.length ? ` — ${errors.join(" · ")}` : ": falta configurar a chave"}.`, { setup: signal, errors });
      return true;
    }
    // As IAs levam segundos para responder: vale o preço de AGORA, o único em que dá para entrar.
    const price = (await this.market.premiumIndex(symbol)).markPrice;
    const now = checkRiskDistance(signal.direction, price, signal.stopLoss, signal.takeProfit);
    const rewardRisk = Math.abs(signal.takeProfit - price) / Math.abs(price - signal.stopLoss);
    if (!now.ok || rewardRisk < 1) {
      emit(symbol, "ai_read", "info", `${symbol}: ${signal.strategyName} (${want}) descartado, o preço andou enquanto as IAs respondiam.`, { opinions: answers, errors });
      return true;
    }
    emit(
      symbol,
      confirmed ? "signal" : "ai_read",
      "info",
      confirmed ? `IA confirmou ${want} em ${symbol} (${interval}): ${signal.strategyName}.` : `IA recusou ${want} em ${symbol} (${interval}): ${signal.strategyName}.`,
      {
        ai: true,
        eligible: false, // só o backtest aprova; a opinião das IAs é medida no teste em frente
        opinions: answers,
        errors,
        signal: { ...signal, entryReference: price, rewardRisk, setupName: signal.strategyName, strategyName: confirmed ? "IA confirmou" : "IA recusou" },
      }
    );
    return true;
  }
}
