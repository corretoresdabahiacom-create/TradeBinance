import { createHmac } from "node:crypto";
import { logger } from "../logger";

/**
 * Cliente REST mínimo para Binance USDⓈ-M Futures.
 *
 * Endpoints e regras conferidos contra o conector OFICIAL da Binance
 * (@binance/derivatives-trading-usds-futures v38, repositório
 * binance/binance-connector-js), em out/2026. Pontos importantes:
 *
 *  - Assinatura HMAC-SHA256 da query string com a API Secret (mesmo método
 *    de common/src/utils.ts do conector oficial).
 *  - `timestamp` precisa estar dentro de `recvWindow` do relógio da
 *    Binance; usamos o offset de GET /fapi/v1/time para não depender do
 *    relógio da máquina (erro -1021 é a falha mais comum de bots em VPS).
 *  - Ordens condicionais (STOP_MARKET / TAKE_PROFIT_MARKET) vão para
 *    POST /fapi/v1/algoOrder com algoType=CONDITIONAL e `triggerPrice`.
 *    O endpoint /fapi/v1/order documenta apenas LIMIT e MARKET hoje.
 *    Bots antigos da lista de referência ainda usam o caminho antigo.
 *  - 429 = limite de taxa; 418 = IP banido temporariamente por insistir
 *    após 429. Respeitamos Retry-After e NUNCA reenviamos uma ordem às
 *    cegas — o resultado de uma ordem é confirmado lendo a POSIÇÃO real.
 *  - -1021 (relógio): ressincroniza e repete uma vez; ressincroniza a
 *    cada 30 min.
 */

export const FUTURES_PROD_URL = "https://fapi.binance.com";
/**
 * Ambiente de teste. A documentação oficial (General Info, out/2026) diz:
 * "The REST base url for testnet is https://demo-fapi.binance.com". As
 * chaves são criadas no Demo Trading da Binance. Quem tem chaves antigas
 * do testnet.binancefuture.com pode apontar para ele com BINANCE_TESTNET_URL.
 */
export const FUTURES_TESTNET_URL = "https://demo-fapi.binance.com";
export const FUTURES_LEGACY_TESTNET_URL = "https://testnet.binancefuture.com";
/** Tempo máximo de uma chamada REST. Sem isso o fetch do Node espera até 5 min. */
export const REQUEST_TIMEOUT_MS = 10_000;

/**
 * Explicações em português para os erros mais comuns de bots, conferidas
 * na documentação oficial e em issues reais (freqtrade #12610,
 * nautilus_trader #3287, ccxt #29688) da migração para Algo Orders.
 */
export const ERROR_HINTS: Record<number, string> = {
  [-1021]: "relógio fora da janela recvWindow; o cliente ressincroniza sozinho.",
  [-1111]: "precisão acima da permitida (quantidade/preço fora do stepSize/tickSize).",
  [-2019]: "margem insuficiente para a ordem.",
  [-2021]: "o gatilho dispararia imediatamente (preço já passou do stop/alvo).",
  [-4045]: "limite de ordens condicionais abertas no símbolo atingido (10); há ordens órfãs para limpar.",
  [-4046]: "tipo de margem já é o pedido (sem mudança necessária).",
  [-4120]:
    "esse tipo de ordem agora só é aceito em POST /fapi/v1/algoOrder (migração da Binance de 2025-12-09); bots antigos quebram aqui.",
};

export class BinanceApiError extends Error {
  constructor(
    message: string,
    readonly httpStatus: number,
    readonly code: number | null,
    readonly retryAfterSec: number | null
  ) {
    super(message);
    this.name = "BinanceApiError";
  }
}

export interface FuturesClientOptions {
  baseUrl: string;
  apiKey?: string;
  apiSecret?: string;
  recvWindowMs?: number;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** Medição de tempos: chamado a cada resposta da Binance (ms de ida e volta). */
  onTiming?: (method: string, path: string, ms: number, ok: boolean) => void;
  /** Chamado a cada sincronização de relógio (relógio da Binance − local, ms). */
  onClockOffset?: (offsetMs: number) => void;
}

type Params = Record<string, string | number | boolean | undefined>;

export function buildQuery(params: Params): string {
  const usp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined) usp.append(k, String(v));
  }
  return usp.toString();
}

export function signQuery(query: string, secret: string): string {
  return createHmac("sha256", secret).update(query).digest("hex");
}

export interface RawKline {
  openTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  closeTime: number;
}

export class FuturesClient {
  private timeOffsetMs = 0;
  private lastSyncAt = 0;
  /** Enquanto > agora, nenhuma chamada sai (429/418 com Retry-After). */
  private bannedUntil = 0;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly opts: FuturesClientOptions) {
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  get hasCredentials(): boolean {
    return Boolean(this.opts.apiKey && this.opts.apiSecret);
  }

  /** Hora atual no relógio da Binance (local + offset sincronizado). */
  serverNow(): number {
    return Date.now() + this.timeOffsetMs;
  }

  private async request<T>(method: string, path: string, params: Params, signed: boolean, retried = false, host = this.opts.baseUrl): Promise<T> {
    if (Date.now() < this.bannedUntil) {
      throw new BinanceApiError(
        `Binance ${method} ${path} → pausado por limite de taxa até ${new Date(this.bannedUntil).toISOString()}`,
        429,
        null,
        Math.ceil((this.bannedUntil - Date.now()) / 1000)
      );
    }
    // Ressincroniza o relógio a cada 30 min (deriva de VPS causa -1021).
    if (signed && this.lastSyncAt > 0 && Date.now() - this.lastSyncAt > 30 * 60_000) {
      try {
        await this.syncTime();
      } catch {
        /* segue com o offset anterior */
      }
    }
    let query: string;
    const headers: Record<string, string> = {};

    if (signed) {
      if (!this.opts.apiKey || !this.opts.apiSecret) {
        throw new Error("Credenciais de API ausentes para chamada autenticada.");
      }
      const full = {
        ...params,
        recvWindow: this.opts.recvWindowMs ?? 5000,
        timestamp: Date.now() + this.timeOffsetMs,
      };
      const base = buildQuery(full);
      query = `${base}&signature=${signQuery(base, this.opts.apiSecret)}`;
      headers["X-MBX-APIKEY"] = this.opts.apiKey;
    } else {
      query = buildQuery(params);
    }

    const url = `${host}${path}${query ? `?${query}` : ""}`;
    // Timeout: estourar = estado DESCONHECIDO (igual a erro de rede) — quem
    // chama nunca reenvia uma ordem às cegas por causa disso.
    const t0 = performance.now();
    const resp = await this.fetchImpl(url, { method, headers, redirect: "error", signal: AbortSignal.timeout(this.opts.timeoutMs ?? REQUEST_TIMEOUT_MS) });
    const text = await resp.text();
    try {
      this.opts.onTiming?.(method, path, performance.now() - t0, resp.ok);
    } catch {
      /* medição nunca derruba a chamada */
    }

    if (!resp.ok) {
      let code: number | null = null;
      let msg = text;
      try {
        const body = JSON.parse(text) as { code?: number; msg?: string };
        code = typeof body.code === "number" ? body.code : null;
        msg = body.msg ?? text;
      } catch {
        /* corpo não-JSON */
      }
      const retryAfter = Number(resp.headers.get("retry-after"));
      const err = new BinanceApiError(
        `Binance ${method} ${path} → HTTP ${resp.status}${code !== null ? ` (${code})` : ""}: ${msg}`,
        resp.status,
        code,
        Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : null
      );
      const hint = code !== null ? ERROR_HINTS[code] : undefined;
      if (hint) err.message += ` — ${hint}`;
      if (resp.status === 429 || resp.status === 418) {
        // 418 = banimento por insistir após 429. Sem Retry-After, espera 60 s (429) ou 5 min (418).
        const waitSec = err.retryAfterSec ?? (resp.status === 418 ? 300 : 60);
        this.bannedUntil = Date.now() + waitSec * 1000;
        logger.warn("Limite de taxa da Binance — pausando chamadas", { status: resp.status, waitSec });
      }
      if (code === -1021 && signed && !retried) {
        // Timestamp fora da janela: ressincroniza e tenta UMA vez. Seguro para
        // ordens: com -1021 a Binance rejeitou a requisição sem executá-la.
        await this.syncTime();
        return this.request<T>(method, path, params, signed, true, host);
      }
      if (resp.status === 451) {
        err.message +=
          " — a Binance bloqueia esta região (ex.: servidores nos EUA). Rode o connector numa região permitida (ex.: Railway EU West / Amsterdã).";
      }
      throw err;
    }
    return (text ? JSON.parse(text) : {}) as T;
  }

  // ── Público ────────────────────────────────────────────────────────────

  /** O que a chave pode fazer. Fica na API principal da Binance, não na de futuros. */
  keyPermissions(): Promise<{ ipRestrict: boolean; enableWithdrawals: boolean; enableMargin: boolean }> {
    return this.request("GET", "/sapi/v1/account/apiRestrictions", {}, true, false, "https://api.binance.com");
  }

  /** Sincroniza o relógio com o servidor da Binance (evita erro -1021). */
  async syncTime(): Promise<number> {
    const before = Date.now();
    const { serverTime } = await this.request<{ serverTime: number }>("GET", "/fapi/v1/time", {}, false);
    const after = Date.now();
    this.timeOffsetMs = serverTime - Math.round((before + after) / 2);
    this.lastSyncAt = Date.now();
    this.opts.onClockOffset?.(this.timeOffsetMs);
    if (Math.abs(this.timeOffsetMs) > 1000) {
      logger.warn("Relógio local diverge da Binance — usando offset", { offsetMs: this.timeOffsetMs });
    }
    return this.timeOffsetMs;
  }

  exchangeInfo(): Promise<{ symbols?: Array<never> }> {
    return this.request("GET", "/fapi/v1/exchangeInfo", {}, false);
  }

  /** Resumo de 24 h de TODOS os pares (uma chamada pesada: só na leitura do mercado). */
  async tickers24h(): Promise<Array<{ symbol: string; quoteVolume: number; changePct: number }>> {
    const rows = await this.request<Array<{ symbol: string; quoteVolume: string; priceChangePercent: string }>>("GET", "/fapi/v1/ticker/24hr", {}, false);
    return rows.map((r) => ({ symbol: r.symbol, quoteVolume: Number(r.quoteVolume), changePct: Number(r.priceChangePercent) }));
  }

  async klines(symbol: string, interval: string, limit = 500, startTime?: number, endTime?: number): Promise<RawKline[]> {
    const rows = await this.request<unknown[][]>(
      "GET",
      "/fapi/v1/klines",
      { symbol, interval, limit: Math.min(limit, 1500), startTime, endTime },
      false
    );
    return rows.map((r) => ({
      openTime: Number(r[0]),
      open: Number(r[1]),
      high: Number(r[2]),
      low: Number(r[3]),
      close: Number(r[4]),
      volume: Number(r[5]),
      closeTime: Number(r[6]),
    }));
  }

  async premiumIndex(symbol: string): Promise<{ markPrice: number; lastFundingRate: number }> {
    const body = await this.request<{ markPrice: string; lastFundingRate: string }>(
      "GET",
      "/fapi/v1/premiumIndex",
      { symbol },
      false
    );
    return { markPrice: Number(body.markPrice), lastFundingRate: Number(body.lastFundingRate) };
  }

  /** Livro de ofertas (público): as `limit` melhores ofertas de cada lado, [preço, quantidade]. */
  async depth(symbol: string, limit = 20): Promise<{ bids: Array<[number, number]>; asks: Array<[number, number]> }> {
    const body = await this.request<{ bids?: string[][]; asks?: string[][] }>("GET", "/fapi/v1/depth", { symbol, limit }, false);
    const rows = (v: string[][] | undefined): Array<[number, number]> =>
      (v ?? []).map((r) => [Number(r[0]), Number(r[1])] as [number, number]).filter(([p, q]) => Number.isFinite(p) && Number.isFinite(q) && p > 0 && q > 0);
    return { bids: rows(body.bids), asks: rows(body.asks) };
  }

  /**
   * Histórico de funding LIQUIDADO (público). Usado tanto pelo backtest
   * quanto pelo bot ao vivo — os dois enxergam exatamente a mesma fonte
   * (a última taxa já liquidada até o momento), evitando que o backtest
   * use um dado diferente do que o bot terá na hora de decidir.
   */
  async fundingHistory(symbol: string, startTime?: number, endTime?: number, limit = 1000): Promise<Array<{ fundingTime: number; fundingRate: number }>> {
    const rows = await this.request<Array<{ fundingTime: number; fundingRate: string }>>(
      "GET",
      "/fapi/v1/fundingRate",
      { symbol, startTime, endTime, limit: Math.min(limit, 1000) },
      false
    );
    return rows.map((r) => ({ fundingTime: Number(r.fundingTime), fundingRate: Number(r.fundingRate) }));
  }

  /**
   * PnL realizado + comissões + funding de um símbolo desde `startTime`
   * (GET /fapi/v1/income). É o resultado REAL da operação, como a Binance
   * contabilizou — não uma estimativa.
   */
  async realizedResultSince(symbol: string, startTime: number): Promise<number> {
    const rows = await this.incomeSince(startTime, symbol);
    return rows
      .filter((r) => ["REALIZED_PNL", "COMMISSION", "FUNDING_FEE"].includes(r.incomeType))
      .reduce((sum, r) => sum + r.income, 0);
  }

  /** Linhas de receita (PnL, comissão, funding) desde `startTime`, com horário. */
  async incomeSince(
    startTime: number,
    symbol?: string
  ): Promise<Array<{ symbol: string; incomeType: string; income: number; time: number }>> {
    // Pagina: a Binance devolve no máximo 1000 linhas por chamada.
    const out: Array<{ symbol: string; incomeType: string; income: number; time: number }> = [];
    let from = startTime;
    for (let page = 0; page < 10; page++) {
      const rows = await this.request<Array<{ symbol: string; incomeType: string; income: string; time: number; tranId?: number }>>(
        "GET",
        "/fapi/v1/income",
        { symbol, startTime: from, limit: 1000 },
        true
      );
      for (const r of rows) out.push({ symbol: r.symbol, incomeType: r.incomeType, income: Number(r.income), time: Number(r.time) });
      if (rows.length < 1000) break;
      const lastTime = Number(rows[rows.length - 1].time);
      // Linhas com o mesmo horário da última podem se repetir na próxima página: remove-as daqui e busca de novo.
      while (out.length && out[out.length - 1].time === lastTime) out.pop();
      if (lastTime <= from) break;
      from = lastTime;
    }
    return out;
  }

  // ── Conta (assinado) ───────────────────────────────────────────────────

  async availableBalance(asset: string): Promise<number> {
    const rows = await this.request<Array<{ asset: string; availableBalance: string }>>(
      "GET",
      "/fapi/v3/balance",
      {},
      true
    );
    const row = rows.find((r) => r.asset === asset);
    return row ? Number(row.availableBalance) : 0;
  }

  /**
   * Posição como a Binance vê. `amountText` é a string original de
   * positionAmt — usada para montar ordens sem passar por float.
   */
  async positionAmount(symbol: string): Promise<{ amount: number; amountText: string; entryPrice: number }> {
    const rows = await this.request<Array<{ symbol: string; positionAmt: string; entryPrice: string }>>(
      "GET",
      "/fapi/v3/positionRisk",
      { symbol },
      true
    );
    const row = rows.find((r) => r.symbol === symbol);
    const amountText = row ? row.positionAmt : "0";
    return { amount: Number(amountText), amountText, entryPrice: row ? Number(row.entryPrice) : 0 };
  }

  async isHedgeMode(): Promise<boolean> {
    const body = await this.request<{ dualSidePosition: boolean }>("GET", "/fapi/v1/positionSide/dual", {}, true);
    return body.dualSidePosition;
  }

  setLeverage(symbol: string, leverage: number): Promise<unknown> {
    return this.request("POST", "/fapi/v1/leverage", { symbol, leverage }, true);
  }

  async setIsolatedMargin(symbol: string): Promise<void> {
    try {
      await this.request("POST", "/fapi/v1/marginType", { symbol, marginType: "ISOLATED" }, true);
    } catch (err) {
      // -4046 = "No need to change margin type." (já está ISOLATED)
      if (err instanceof BinanceApiError && err.code === -4046) return;
      throw err;
    }
  }

  // ── Ordens (assinado) ──────────────────────────────────────────────────

  newMarketOrder(params: {
    symbol: string;
    side: "BUY" | "SELL";
    quantity: string;
    clientOrderId: string;
    reduceOnly?: boolean;
  }): Promise<{ orderId: number; status: string; avgPrice: string; executedQty: string }> {
    return this.request(
      "POST",
      "/fapi/v1/order",
      {
        symbol: params.symbol,
        side: params.side,
        type: "MARKET",
        quantity: params.quantity,
        newClientOrderId: params.clientOrderId,
        reduceOnly: params.reduceOnly ? "true" : undefined,
        newOrderRespType: "RESULT",
      },
      true
    );
  }

  queryOrder(symbol: string, clientOrderId: string): Promise<{ status: string; avgPrice: string; executedQty: string }> {
    return this.request("GET", "/fapi/v1/order", { symbol, origClientOrderId: clientOrderId }, true);
  }

  /**
   * Ordem condicional de proteção (stop ou alvo) que FECHA a posição
   * inteira ao disparar (closePosition=true). Disparo pelo MARK_PRICE
   * (menos sujeito a pavio manipulado do último negócio) e priceProtect
   * ligado.
   */
  newProtectiveOrder(params: {
    symbol: string;
    side: "BUY" | "SELL";
    type: "STOP_MARKET" | "TAKE_PROFIT_MARKET";
    triggerPrice: string;
    clientAlgoId: string;
  }): Promise<{ algoId: number; algoStatus?: string }> {
    return this.request(
      "POST",
      "/fapi/v1/algoOrder",
      {
        algoType: "CONDITIONAL",
        symbol: params.symbol,
        side: params.side,
        type: params.type,
        triggerPrice: params.triggerPrice,
        closePosition: "true",
        workingType: "MARK_PRICE",
        priceProtect: "true", // enum oficial: 'true' | 'false' (minúsculo)
        clientAlgoId: params.clientAlgoId,
      },
      true
    );
  }

  openAlgoOrders(
    symbol: string
  ): Promise<Array<{ algoId: number; clientAlgoId: string; orderType?: string; type?: string; side?: string; triggerPrice?: string; closePosition?: boolean | string }>> {
    return this.request("GET", "/fapi/v1/openAlgoOrders", { symbol }, true);
  }

  cancelAllAlgoOrders(symbol: string): Promise<unknown> {
    return this.request("DELETE", "/fapi/v1/algoOpenOrders", { symbol }, true);
  }
}
