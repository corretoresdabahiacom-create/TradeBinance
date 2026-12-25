import { atrSeries, emaSeries, rsiSeries } from "../patterns/features";
import { detectCandlePatterns, PATTERN_LABELS } from "../signals/candle-patterns";
import { closedCandlesOnly } from "../signals/indicators";
import { priceLevels, reversalAt } from "../signals/support-resistance";
import type { Candle, StrategySignal } from "../signals/types";
import type { FuturesClient } from "../exchange/futures-client";
import { COST_PCT } from "./market-scan";
import type { ClaudeBudget } from "./budget";
import type { AiProvider, Arbiter } from "./providers";

export interface Opinion {
  ai: string;
  decision: "COMPRA" | "VENDA" | "AGUARDAR";
  /** false = a IA respondeu, mas em dúvida. */
  sure: boolean;
  reason: string;
  /** O que a IA leu antes de decidir: tendência, níveis, velas, indicadores. */
  analysis: string[];
}

export interface Review {
  /** null = nenhuma IA respondeu: não há aprovação nem recusa. */
  approved: boolean | null;
  /** As IAs divergiram ou não tiveram certeza: é o único caso em que a Claude é consultada. */
  doubt: boolean;
  opinions: Opinion[];
  errors: string[];
}

const TRADER =
  "Você é um trader profissional de futuros da Binance, disciplinado e cético: a sua prioridade é não perder dinheiro. Recusar é uma decisão normal. " +
  "Use SOMENTE os números recebidos, que são reais da Binance; nunca invente preço, notícia ou indicador. " +
  "Leia nesta ordem: tendência (tempo atual e maior), suporte e resistência, modelo e posição da vela (martelo, martelo invertido, enforcado, estrela cadente, engolfo, harami, doji, estrelas), indicadores (médias, RSI, ATR, volume) e espaço até o próximo nível. " +
  "Dê mais peso à tendência do que ao formato isolado da vela: em cripto, a maioria dos padrões de vela sozinhos não se mostrou útil. " +
  "Recuse compra colada numa resistência e venda colada num suporte, entrada contra a tendência do tempo maior sem reversão clara, e alvo que não pague os custos. " +
  `Cada operação custa ${COST_PCT}% entre taxas e slippage. Responda em português, curto e direto.`;

const text = (description: string) => ({ type: "string", description });
/** A análise vem antes da decisão de propósito: a IA estuda cada ponto e só então decide. */
const VERDICT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["tendencia", "suporte_resistencia", "velas", "indicadores", "decisao", "certeza", "motivo"],
  properties: {
    tendencia: text("tempo atual e maior, 1 frase"),
    suporte_resistencia: text("níveis próximos e espaço até o alvo, 1 frase"),
    velas: text("tipo da vela e onde ela apareceu, 1 frase"),
    indicadores: text("médias, RSI, ATR e volume, 1 frase"),
    decisao: { type: "string", enum: ["COMPRA", "VENDA", "AGUARDAR"] },
    certeza: { type: "string", enum: ["ALTA", "DUVIDA"], description: "DUVIDA quando houver argumento forte dos dois lados" },
    motivo: text("até 2 frases"),
  },
};

export const clip = (v: unknown, n: number) => (typeof v === "string" ? v.trim().slice(0, n) : "");

export function parseVerdict(ai: string, raw: unknown): Opinion {
  const o = raw as Record<string, unknown> | null;
  const d = o?.decisao;
  if (d !== "COMPRA" && d !== "VENDA" && d !== "AGUARDAR") throw new Error("decisão fora do formato");
  const analysis = [["Tendência", o?.tendencia], ["Suporte e resistência", o?.suporte_resistencia], ["Velas", o?.velas], ["Indicadores", o?.indicadores]]
    .filter(([, v]) => clip(v, 300))
    .map(([k, v]) => `${k}: ${clip(v, 300)}`);
  return { ai, decision: d, sure: o?.certeza === "ALTA", reason: clip(o?.motivo, 400), analysis };
}

/** Resumo numérico do gráfico para a IA: são as mesmas velas da tela da Binance, sem erro de leitura de imagem. */
export function describe(candles: Candle[]): Record<string, unknown> {
  const n = candles.length - 1;
  const closes = candles.map((c) => c.close);
  const p = (v: number) => Number(v.toPrecision(7));
  const atrs = atrSeries(candles);
  const atr = atrs[n];
  const avgVolume = candles.slice(-21, -1).reduce((a, c) => a + c.volume, 0) / Math.max(1, Math.min(20, n));
  const names = (upTo: number) => {
    const part = candles.slice(0, upTo + 1);
    return [...detectCandlePatterns(part, atrs[upTo]).map((m) => PATTERN_LABELS[m.pattern]), reversalAt("support", part, atrs[upTo]), reversalAt("resistance", part, atrs[upTo])].filter(Boolean);
  };
  return {
    ema20: p(emaSeries(closes, 20)[n]),
    ema50: p(emaSeries(closes, 50)[n]),
    rsi14: Math.round(rsiSeries(candles)[n]),
    atr14: p(atr),
    volume_da_ultima_vela_vs_media_20: avgVolume > 0 ? Number((candles[n].volume / avgVolume).toFixed(2)) : null,
    suportes_resistencias: priceLevels(candles, atr).map((l) => ({ preco: p(l.price), toques: l.touches })),
    formas_possiveis_da_vela: { ultima: [...new Set(names(n))], penultima: [...new Set(names(n - 1))], aviso: "o nome certo depende do lugar: martelo no suporte, enforcado na resistência" },
    velas_da_mais_antiga_para_a_mais_nova: candles.slice(-40).map((c) => [p(c.open), p(c.high), p(c.low), p(c.close), Math.round(c.volume)]),
    formato_da_vela: "[abertura, máxima, mínima, fechamento, volume]",
  };
}

const HIGHER: Record<string, string> = { "1m": "15m", "3m": "15m", "5m": "1h", "15m": "1h", "30m": "4h", "1h": "4h", "2h": "1d", "4h": "1d", "1d": "1d" };

/** ChatGPT e Gemini analisam; a Claude só desempata. O teto diário é dividido entre o robô e o Leitor de mercado. */
export class AiDesk {
  private day = "";
  used = 0;
  /** Problema da última consulta (chave inválida, sem saldo…), para o painel mostrar. */
  lastError: string | null = null;

  constructor(
    readonly providers: AiProvider[],
    readonly maxPerDay = 40,
    readonly claude: { arbiter: Arbiter; budget: ClaudeBudget } | null = null
  ) {}

  /** Há alguma IA configurada: o robô só entra com aprovação delas. */
  get active(): boolean {
    return this.providers.length > 0 || this.claude !== null;
  }

  /** Reserva uma análise no teto diário (cada uma pode custar dinheiro nas contas das IAs). */
  private allow(limit: number): boolean {
    const d = new Date().toISOString().slice(0, 10);
    if (d !== this.day) {
      this.day = d;
      this.used = 0;
    }
    if (this.used >= limit) return false;
    this.used++;
    return true;
  }

  async askAll<T>(user: string, schema: Record<string, unknown>, parse: (ai: string, raw: unknown) => T, limit = this.maxPerDay): Promise<{ answers: T[]; errors: string[] }> {
    if (this.providers.length === 0) return { answers: [], errors: [] };
    if (!this.allow(limit)) return { answers: [], errors: [`teto de ${limit} análises por dia atingido`] };
    const res = await Promise.allSettled(this.providers.map(async (p) => parse(p.name, await p.ask(TRADER, user, schema))));
    const errors = res.flatMap((x, i) => (x.status === "rejected" ? [`${this.providers[i].name}: ${(x.reason as Error).message}`.slice(0, 220)] : []));
    this.lastError = errors.length ? errors.join(" · ").slice(0, 300) : null;
    return { answers: res.flatMap((x) => (x.status === "fulfilled" ? [x.value] : [])), errors };
  }

  /**
   * Estudo completo de UMA entrada achada pelas regras. Todas aprovam com certeza → aprova. Todas recusam → recusa. Dúvida →
   * a Claude decide, se `claudeMaxUsd` (limite do mês) permitir; sem ela, dúvida é não entrar.
   */
  async review(market: FuturesClient, signal: StrategySignal, candles: Candle[], fundingRate: number | undefined, opts: { limit?: number; claudeMaxUsd?: number } = {}): Promise<Review> {
    if (this.providers.length === 0) {
      return { approved: null, doubt: false, opinions: [], errors: this.claude ? ["falta a chave do Gemini ou do ChatGPT: a Claude só entra para desempatar"] : [] };
    }
    const higher = HIGHER[signal.interval] ?? "1d";
    const big = closedCandlesOnly(await market.klines(signal.symbol, higher, 200), market.serverNow());
    const question =
      `Par ${signal.symbol}, tempo ${signal.interval}. As regras encontraram: ${signal.strategyName}, ${signal.direction === "LONG" ? "COMPRA" : "VENDA"}.\n` +
      `Motivos: ${signal.reasons.join(" ")}\nEntrada ${signal.entryReference}, stop ${signal.stopLoss}, alvo ${signal.takeProfit}. Funding ${fundingRate ?? "desconhecido"}.\n` +
      `Estude o gráfico e decida: vale entrar agora? Responda a direção se vale, ou AGUARDAR se não vale.\n` +
      `Gráfico ${signal.interval}: ${JSON.stringify(describe(candles))}\nGráfico ${higher}: ${JSON.stringify(describe(big))}`;
    const { answers, errors } = await this.askAll(question, VERDICT_SCHEMA, parseVerdict, opts.limit);
    if (answers.length === 0) return { approved: null, doubt: false, opinions: answers, errors };
    const want = signal.direction === "LONG" ? "COMPRA" : "VENDA";
    const yes = answers.filter((a) => a.decision === want);
    const doubt = yes.length === answers.length ? yes.some((a) => !a.sure) : yes.length > 0 || answers.every((a) => !a.sure);
    if (!doubt) return { approved: yes.length > 0, doubt, opinions: answers, errors };
    if (!this.claude || !opts.claudeMaxUsd) return { approved: false, doubt, opinions: answers, errors };
    try {
      const final = await this.askClaude(`${question}\nOutras IAs ficaram em dúvida: ${JSON.stringify(answers.map((a) => ({ decisao: a.decision, certeza: a.sure ? "ALTA" : "DUVIDA", motivo: a.reason })))}\nVocê desempata. Se a dúvida continuar, responda AGUARDAR.`, opts.claudeMaxUsd);
      return { approved: final.decision === want, doubt, opinions: [...answers, final], errors };
    } catch (err) {
      const problem = `Claude não desempatou: ${(err as Error).message}`.slice(0, 220);
      this.lastError = problem;
      return { approved: false, doubt, opinions: answers, errors: [...errors, problem] };
    }
  }

  private async askClaude(question: string, maxUsd: number): Promise<Opinion> {
    const { arbiter, budget } = this.claude!;
    const read = await budget.spend(maxUsd, arbiter.worstUsd(TRADER, question), () => arbiter.ask(TRADER, question, VERDICT_SCHEMA));
    return parseVerdict("Claude", read());
  }
}
