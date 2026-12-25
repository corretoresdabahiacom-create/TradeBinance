import { FuturesClient, FUTURES_PROD_URL } from "../exchange/futures-client";
import { parseSymbolRules, type SymbolRules } from "../exchange/filters";
import { buildEligibilityReport, comboKey, type EligibilityReport } from "../backtest/runner";
import { DEFAULT_BACKTEST_CONFIG } from "../backtest/engine";
import { INTERVAL_MS } from "../backtest/data";
import { averageTrueRange, closedCandlesOnly } from "../signals/indicators";
import { fitTriggerPrice } from "../exchange/filters";
import { ALL_STRATEGIES, strategyById } from "../signals/strategies";
import { loadClosedCandles, loadFundingHistory } from "../backtest/data";
import { buildEarlyReport, detectEarly, EARLY_CHECKPOINTS, partialBar } from "../backtest/intrabar";
import { makeFundingLookup } from "../backtest/engine";
import { decisionToSignal, directionLabel, PatternEngine, type PendingBase } from "../patterns/engine";
import { SettingsSource, uploadOccurrences } from "../patterns/worker-sync";
import { DEFAULT_OPERATION, DEFAULT_SETTINGS, insideSchedule, RISK_PROFILES, type BotSettings, type OperationSettings } from "../patterns/settings";
import type { Candle, StrategySignal } from "../signals/types";
import { logger } from "../logger";
import { ControlSource, DEFAULT_CONTROL, type AutoEntryRequest, type ControlState, type ManualOrderRequest } from "./control";
import { AUTO_LATE_MS, decideArrow, decisionLeadMs, EXIT_BEFORE_CLOSE_MS, nextBoundary, previewLeadMs, type ArrowCandidate } from "./auto-entry";
import { redactConfig, type BotConfig } from "./config";
import { EventReporter } from "./events";
import { WorkerPaperAccountStore } from "./paper-account";
import { ExchangeExecutor, PaperExecutor, type CheckOutcome, type Executor, type GuardTicket, type ManagedPosition } from "./executors";
import {
  canOpenPosition,
  createRiskState,
  registerClose,
  registerOpen,
  rollDayIfNeeded,
  summarizeIncomeToday,
  utcDayKey,
  type RiskLimits,
  type RiskState,
} from "./risk";
import { planOrder } from "./sizing";
import { planManualEntry } from "./manual-entry";
import { earlyTarget, estimateCosts, latency, netEdgeProblem, volPerMinuteFromAtr, type CostEstimate } from "./latency";
import type { OrderPlan } from "./sizing";
import type { AiDesk } from "../ai/desk";

const LOOP_MS = 20_000;
/** Tempos aceitos na entrada manual e no programador (mesmo fora de BOT_INTERVALS). */
export const MANUAL_INTERVALS = ["5m", "15m", "1h"];
/** Velas pedidas a cada leitura: cobre a estratégia que olha mais longe (200), para o robô ver o mesmo que o backtest. */
const KLINES = 250;
/** O ciclo roda logo depois de a vela fechar; se a Binance ainda não a entregou, tenta de novo em seguida. */
const CLOSE_GRACE_MS = 200;
const CLOSE_RETRY_MS = 250;
const CLOSE_RETRY_WINDOW_MS = 5_000;
/** Pedido de fechar TODAS as posições do robô (vai no lugar do símbolo). */
export const ALL_POSITIONS = "TODAS";
/** Painel aberto há pouco (alguém olhando): o robô consulta o painel mais rápido, para a entrada manual sair logo. */
const FAST_CONTROL_POLL_MS = 2_000;
const APP_SEEN_FRESH_MS = 3 * 60_000;
/** Slippage de saída que o backtest já considera (%), além da taxa. */
const BACKTEST_EXIT_SLIPPAGE_PCT = 0.02;
const FEE_PCT_PER_SIDE = 0.05;

/** Quanto o preço pode andar desde o sinal antes de a entrada virar "atrasada" (a favor) ou "contra" (rumo ao stop), em R. */
const MAX_CHASE_R = 0.3;
const MAX_ADVERSE_R = 0.5;

/**
 * Compara o preço ATUAL com o do sinal. A favor demais → entrada atrasada (alvo mais perto, stop mais longe). Contra demais
 * → o preço já caminha para o stop. Nos dois casos não entra.
 */
export function chaseProblem(direction: "LONG" | "SHORT", signalPrice: number, stop: number, now: number): string | null {
  const risk = Math.abs(signalPrice - stop);
  if (!(risk > 0) || !(signalPrice > 0) || !(now > 0)) return null;
  const moveR = ((now - signalPrice) / risk) * (direction === "LONG" ? 1 : -1);
  const pct = (Math.abs(now - signalPrice) / signalPrice) * 100;
  if (moveR > MAX_CHASE_R) return `Entrada atrasada: desde o sinal o preço já andou ${pct.toFixed(2)}% a favor (${moveR.toFixed(2)}R); entrar agora pioraria risco/retorno.`;
  if (moveR < -MAX_ADVERSE_R) return `Preço já andou ${pct.toFixed(2)}% contra desde o sinal (${(-moveR).toFixed(2)}R rumo ao stop); sinal descartado.`;
  return null;
}

/**
 * Velas fechadas. A resposta já trazer a vela SEGUINTE prova que a anterior é definitiva; sem essa prova, espera 1 s de
 * folga no relógio da Binance. É o que permite decidir dezenas de milésimos depois do fechamento, sem repintura.
 */
export function finalCandles(raw: Candle[], serverNow: number): Candle[] {
  const newest = raw.length ? raw[raw.length - 1].openTime : 0;
  return raw.filter((c) => c.openTime < newest ? c.closeTime < serverNow : c.closeTime < serverNow - 1000);
}

/** Registra os tempos reais de cada chamada à Binance (ver latency.ts). */
const TIMING_HOOKS = {
  onTiming: (method: string, path: string, ms: number, ok: boolean) => {
    if (!ok) return;
    if (method === "POST" && path === "/fapi/v1/order") latency.add("order", ms);
    else if (method === "GET" && /^\/fapi\/v1\/(klines|depth|premiumIndex|time|ticker)/.test(path)) latency.add("rest", ms);
  },
  onClockOffset: (offset: number) => {
    latency.clockOffsetMs = offset;
  },
};
/** Sinal só é aceito se o candle fechou há pouco — nunca age em candle velho (ex.: após reinício). */
const MAX_SIGNAL_AGE_MS = 120_000;
const ELIGIBILITY_REFRESH_MS = 24 * 3_600_000;
/** Teste da vela em movimento: começa 30 s depois de ligar (não atrasa a partida) e repete a cada 24 h. */
const EARLY_START_DELAY_MS = 30_000;
const FUNDING_CACHE_MS = 10 * 60_000;
const SETTINGS_POLL_MS = 60_000;
/** O botão de emergência é lido com frequência própria: precisa agir em segundos, não a cada ciclo. */
const CONTROL_POLL_MS = 10_000;
const PATTERN_REPORT_MS = 60 * 60_000;
const OCCURRENCE_UPLOAD_MS = 30_000;
/**
 * Ocorrências NOVAS por dia (UTC). Cada uma grava 3 linhas no D1 e o plano grátis dá 100 mil/dia para tudo (status, conta demo, parada).
 * shortcut: a conta zera se o robô reiniciar, guardar no Worker se passar a reiniciar várias vezes por dia formando memória nova.
 */
const MAX_NEW_OCCURRENCES_PER_DAY = 10_000;
/** Fora da classe: trocar de modo recria o robô, e o teto é do dia, não do robô. */
const uploads = { day: 0, count: 0 };
/** Combo da memória de padrões na lista de elegibilidade. */
export const PATTERN_STRATEGY_ID = "pattern_memory";

export interface WorkerLink {
  workerUrl: string;
  token: string;
  fetchImpl?: typeof fetch;
  /** Só para testes: intervalo de leitura do botão de emergência. */
  controlPollMs?: number;
  /** Depois de PARAR TUDO, por quanto tempo o robô ainda consulta o painel (padrão 60 s). Passado isso, para de perguntar. */
  stopPollWindowMs?: number;
  /** Opcional: depois da janela, espia o painel a cada tanto tempo (0 = nunca; só reiniciando o serviço). */
  stopWakeMs?: number;
}

/** Depois de PARAR TUDO o robô consulta o painel por 1 minuto e então para de perguntar. */
export const STOP_POLL_WINDOW_MS = 60_000;

/**
 * Bot de sinais + execução para Binance USDⓈ-M Futures.
 *
 * Fluxo a cada ~20 s:
 *   1. Vira o dia (UTC) se preciso.
 *   2. Acompanha posições abertas (fechamento por stop/alvo, stop sumido,
 *      tempo máximo igual ao do backtest).
 *   3. Para cada símbolo × timeframe com candle recém-FECHADO: roda as
 *      estratégias, publica os sinais, e só tenta operar os elegíveis.
 *   4. Travas de risco → dimensionamento → execução protegida.
 */
export class TradingBot {
  private readonly market = new FuturesClient({ baseUrl: FUTURES_PROD_URL, ...TIMING_HOOKS }); // dados reais p/ backtest
  private readonly trading: FuturesClient; // dados e ordens do modo escolhido
  private readonly executor: Executor;
  private readonly rules = new Map<string, SymbolRules>();
  private readonly lastCandle = new Map<string, number>();
  /** Últimas velas fechadas por símbolo|tempo (volatilidade para o custo de atraso). */
  private readonly recentCandles = new Map<string, Candle[]>();
  private readonly positions = new Map<string, ManagedPosition>();
  private readonly preparedLeverage = new Map<string, number>();
  private readonly fundingCache = new Map<string, { at: number; rate: number | undefined }>();
  /**
   * Fichas de vigilância: posições em estado incerto (entrada sem
   * confirmação, stop não confirmado, posição sem dono). Cada ciclo tenta
   * levá-las a "protegida" ou "zerada"; o símbolo fica bloqueado enquanto isso.
   */
  private readonly guards = new Map<string, GuardTicket>();
  private readonly guardAlertAt = new Map<string, number>();
  private tickInFlight: Promise<void> | null = null;
  private readonly prefetched = new Map<string, Promise<Candle[]>>();
  private eligible = new Set<string>();
  private eligibilityAt = 0;
  /** Combinações aprovadas no teste da vela em movimento (velas de 1 min reais). */
  private earlyEligible = new Set<string>();
  private earlyTimer: ReturnType<typeof setTimeout> | null = null;
  private earlyRunning = false;
  /** Checagens já feitas (símbolo|tempo|abertura da vela|minuto) e entradas antecipadas por vela. */
  private readonly earlySeen = new Set<string>();
  private readonly earlyTraded = new Set<string>();
  private readonly settingsSource: SettingsSource | null;
  private readonly controlSource: ControlSource | null;
  private control: ControlState = DEFAULT_CONTROL;
  private controlTimer: ReturnType<typeof setTimeout> | null = null;
  /** Enquanto aplica um comando de controle (fechar posições etc.), o ciclo normal espera. */
  private controlBusy = false;
  /** false = desconectado pelo aplicativo: nenhuma chamada privada à conta. */
  private accountReady = false;
  /** PARAR TUDO: nenhuma leitura de candle nem de conta; só consulta o controle para saber quando religar. */
  private stopped = false;
  private stoppedAt: number | null = null;
  private lastWakeAt = 0;
  private dormantLogged = false;
  /** Já carregou relógio, regras dos símbolos, elegibilidade e memória de padrões? */
  private marketReady = false;
  private startedAt: number | null = null;
  private readonly patterns: PatternEngine;
  private readonly fundingHistory = new Map<string, Array<{ fundingTime: number; fundingRate: number }>>();
  private patternEligible = new Set<string>();
  private patternReportAt = 0;
  private settingsAt = 0;
  private settingsErrorAt = 0;
  private stopRequested = false;
  private uploadAt = 0;
  private uploading = false;
  private patternsReady = false;
  private risk!: RiskState;
  private running = false;
  /** Entradas em estudo pelas IAs, uma fila por moeda. */
  private readonly reviews = new Map<string, Promise<void>>();
  private readonly envSymbols: string[];
  /** Última lista de moedas aplicada (ou que falhou, até symbolsRetryAt). */
  private symbolsKey = "";
  private symbolsBusy = false;
  private symbolsRetryAt = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly cfg: BotConfig,
    private readonly events: EventReporter,
    private readonly worker: WorkerLink | null = null,
    /** IAs que precisam aprovar cada entrada. Sem nenhuma chave configurada, o robô decide só pelas regras. */
    private readonly desk: AiDesk | null = null
  ) {
    this.envSymbols = cfg.symbols;
    this.settingsSource = worker ? new SettingsSource(worker.workerUrl, worker.fetchImpl, worker.token) : null;
    this.controlSource = worker ? new ControlSource(worker.workerUrl, worker.fetchImpl, worker.token) : null;
    const maxDays = cfg.patternHistoryDays + 2;
    this.patterns = new PatternEngine(
      () => this.activeStrategies(),
      Math.ceil((maxDays * 86_400_000) / Math.min(...cfg.intervals.map((i) => INTERVAL_MS[i])))
    );
    this.trading =
      cfg.mode === "paper"
        ? this.market
        : new FuturesClient({
            baseUrl: cfg.mode === "testnet" ? cfg.testnetUrl : FUTURES_PROD_URL,
            apiKey: cfg.apiKey,
            apiSecret: cfg.apiSecret,
            ...TIMING_HOOKS,
          });
    this.executor =
      cfg.mode === "paper"
        ? new PaperExecutor(this.market, cfg.paperStartBalance, undefined, undefined, undefined, {
            store: worker ? new WorkerPaperAccountStore(worker.workerUrl, worker.token, worker.fetchImpl ?? fetch) : undefined,
          })
        : new ExchangeExecutor(cfg.mode, this.trading, cfg.quoteAsset);
  }

  private get limits(): RiskLimits {
    const p = RISK_PROFILES[this.operation.profile];
    return {
      maxDailyLossPct: Math.min(this.cfg.maxDailyLossPct, p.maxDailyLossPct),
      maxOpenPositions: Math.min(this.cfg.maxOpenPositions, p.maxOpenPositions),
      maxTradesPerDay: Math.min(this.cfg.maxTradesPerDay, p.maxTradesPerDay),
      cooldownAfterLossMs: Math.max(this.cfg.cooldownAfterLossMs, p.cooldownMin * 60_000),
      killSwitch: this.cfg.killSwitch,
    };
  }

  private get primarySymbol(): string {
    return this.cfg.symbols[0];
  }

  private get settings(): BotSettings {
    return this.settingsSource?.get() ?? DEFAULT_SETTINGS;
  }

  /** Valor por operação, horário e entrada antecipada definidos no painel (sem painel: valor do .env, padrão 0). */
  private get operation(): OperationSettings {
    if (this.settingsSource?.loaded) return this.settings.operation;
    return { ...DEFAULT_OPERATION, tradeValueUsd: this.cfg.defaultTradeValueUsd };
  }

  /** Motivo para NÃO abrir posição agora pelo que o usuário definiu no painel (valor 0 ou fora do horário). */
  private operationBlocks(now: number): string | null {
    const op = this.operation;
    if (!(op.tradeValueUsd > 0)) return "Valor por operação = 0 no aplicativo: o robô só sinaliza. Defina em Modelo, valor das entradas e horário.";
    if (!insideSchedule(op.schedule, now)) return `Fora do horário de operação (${op.schedule.start}–${op.schedule.end}, Brasília): só sinal.`;
    return null;
  }

  /** Estratégias liberadas no .env E ligadas no aplicativo. */
  private activeStrategies() {
    const on = new Set<string>(this.settings.strategies);
    return ALL_STRATEGIES.filter((s) => this.cfg.strategies.includes(s.id) && on.has(s.id));
  }

  private fundingAt(symbol: string) {
    return makeFundingLookup(this.fundingHistory.get(symbol) ?? []);
  }

  /** Forma a memória de padrões com candles REAIS de produção (mesma fonte do backtest). */
  private async loadPatternCombo(symbol: string, interval: string): Promise<void> {
    const candles = await loadClosedCandles(this.market, symbol, interval, this.cfg.patternHistoryDays, this.market.serverNow());
    this.patterns.load(symbol, interval, INTERVAL_MS[interval], candles, this.fundingAt(symbol));
  }

  private async bootstrapPatterns(): Promise<void> {
    for (const symbol of this.cfg.symbols) {
      try {
        this.fundingHistory.set(symbol, await loadFundingHistory(this.market, symbol, this.cfg.patternHistoryDays));
        for (const interval of this.cfg.intervals) await this.loadPatternCombo(symbol, interval);
      } catch (err) {
        this.events.emit(symbol, "error", "warning", `Memória de padrões não pôde ser formada: ${(err as Error).message}`);
      }
    }
    this.patternsReady = true;
    this.publishPatternReport("Memória de padrões formada com o histórico real.");
  }

  /** Walk-forward + calibração por limiar, publicado no painel e usado como elegibilidade. */
  private publishPatternReport(message: string): void {
    const now = Date.now();
    const reports = this.patterns.report(this.settings, now);
    const active = this.settings.patternMemory.activeProfile;
    this.patternEligible = new Set(
      reports.filter((r) => r.profiles[active].eligible).map((r) => comboKey(r.symbol, r.interval, PATTERN_STRATEGY_ID))
    );
    this.patternReportAt = now;
    const build = (top: number) => ({
      settings: this.settings,
      settingsUpdatedAt: this.settingsSource?.lastUpdatedAt ?? null,
      patternTradingAllowed: this.cfg.patternTradingAllowed,
      combos: reports.map((r) => ({ ...r, topSignatures: r.topSignatures.slice(0, top) })),
    });
    // O Worker recusa eventos acima de 64 KB: com muitos pares, corta a lista de padrões.
    let data = build(15);
    for (const top of [8, 3, 0]) if (JSON.stringify(data).length > 60_000) data = build(top);
    this.events.emit(this.primarySymbol, "pattern_report", "info", message, data);
  }

  private async syncSettings(force = false): Promise<void> {
    if (!this.settingsSource) return;
    if (!force && Date.now() - this.settingsAt < SETTINGS_POLL_MS) return;
    this.settingsAt = Date.now();
    const before = this.settings;
    const { changed, errors } = await this.settingsSource.refresh();
    if (errors?.length) {
      // Nunca falhar em silêncio: sem isso, o robô seguiria com a configuração antiga sem ninguém saber.
      const now = Date.now();
      if (now - this.settingsErrorAt > 30 * 60_000) {
        this.settingsErrorAt = now;
        this.events.emit(this.primarySymbol, "error", "warning", `Não foi possível ler as configurações do aplicativo (${errors.join("; ")}). O robô segue com a última configuração válida.`);
      }
    }
    if (!changed) return;
    const after = this.settings;
    this.events.emit(this.primarySymbol, "settings_applied", "info", "Configurações do aplicativo aplicadas ao robô.", { settings: after });
    if (!this.patternsReady) return; // a memória ainda vai ser formada já com estas configurações
    const needsRebuild =
      JSON.stringify(before.strategies) !== JSON.stringify(after.strategies) ||
      before.patternMemory.learnFromStrategies !== after.patternMemory.learnFromStrategies;
    if (needsRebuild) {
      for (const symbol of this.cfg.symbols) for (const interval of this.cfg.intervals) await this.loadPatternCombo(symbol, interval);
    }
    this.publishPatternReport("Relatório da memória recalculado com as novas configurações.");
  }

  private async uploadPatternOccurrences(): Promise<void> {
    if (!this.worker || this.uploading || Date.now() - this.uploadAt < OCCURRENCE_UPLOAD_MS) return;
    this.uploadAt = Date.now();
    const day = Math.floor(this.uploadAt / 86_400_000);
    if (day !== uploads.day) [uploads.day, uploads.count] = [day, 0];
    if (uploads.count >= MAX_NEW_OCCURRENCES_PER_DAY) return; // o resto segue amanhã; o robô usa a memória local, completa
    const batch = this.patterns.drainDone(500);
    if (batch.length === 0) return;
    this.uploading = true;
    try {
      uploads.count += await uploadOccurrences(this.worker.workerUrl, this.worker.token, batch, this.worker.fetchImpl);
    } catch {
      this.patterns.requeue(batch); // tenta de novo no próximo ciclo; o banco ignora repetidas
    } finally {
      this.uploading = false;
    }
  }

  async start(): Promise<void> {
    const sym = this.primarySymbol;
    this.events.emit(sym, "bot_started", "info", `Bot iniciado em modo ${this.cfg.mode.toUpperCase()}.`, {
      config: redactConfig(this.cfg),
    });

    // O estado do botão de emergência vem ANTES de qualquer chamada à conta:
    // se o usuário desconectou enquanto o robô estava fora, nem encosta nela.
    await this.pollControl();
    const offline = this.control.disconnect;

    if (this.stopped) {
      // Começou já em PARAR TUDO: não lê candle nenhum até religarem.
      this.risk = createRiskState(0, Date.now());
    } else {
      await this.initMarket();
      if (offline) {
        this.risk = createRiskState(0, Date.now()); // sem conta: só observa o mercado até reconectarem
      } else {
        await this.connectAccount(true);
      }
    }
    if (this.stopRequested) return; // pediram para parar durante a inicialização
    this.scheduleControlPoll();
    this.syncAutoEntry();
    if (this.cfg.earlyBacktestDays > 0) this.earlyTimer = setTimeout(() => void this.refreshEarly(), EARLY_START_DELAY_MS);
    this.startedAt = Date.now();
    this.running = true;
    void this.tick();
  }

  /** Relógio da Binance, regras dos símbolos, elegibilidade e memória de padrões (leituras de mercado). */
  private async initMarket(): Promise<void> {
    if (this.marketReady) {
      // Religando depois de PARAR TUDO: os candles do intervalo parado não existem aqui — refaz a memória com o histórico real.
      try {
        await this.trading.syncTime();
      } catch (err) {
        if (this.cfg.mode !== "paper") throw err;
      }
      await this.refreshEligibility();
      await this.syncSettings(true);
      await this.bootstrapPatterns();
      return;
    }
    // Relógio da Binance também no papel: decide "candle fechado" pelo
    // horário do servidor, não pelo relógio da máquina.
    try {
      await this.trading.syncTime();
    } catch (err) {
      if (this.cfg.mode !== "paper") throw err;
    }
    // Dados de mercado (produção) usados no pré-sinal: relógio da Binance de produção também.
    if (this.market !== this.trading) await this.market.syncTime().catch(() => undefined);

    void this.desk?.claude?.budget.refresh().catch(() => undefined); // só para o painel mostrar; cada consulta confere de novo
    await this.syncSettings(true); // antes de tudo: é o painel que diz quais moedas operar
    const want = this.wantedSymbols();
    this.cfg.symbols = await this.loadSymbols(want);
    this.symbolsKey = want.join();
    await this.refreshEligibility();
    await this.bootstrapPatterns();
    this.marketReady = true;
  }

  /** Moedas escolhidas no painel; sem escolha, as de BOT_SYMBOLS. */
  private wantedSymbols(): string[] {
    return this.operation.symbols.length > 0 ? this.operation.symbols : this.envSymbols;
  }

  /** Lê as regras de cada moeda. A que a Binance não negocia fica de fora, com aviso; sem nenhuma válida, dá erro. */
  private async loadSymbols(want: string[]): Promise<string[]> {
    const info = await this.trading.exchangeInfo();
    const ok: string[] = [];
    for (const s of want) {
      try {
        const rules = parseSymbolRules(info as never, s);
        if (rules.status !== "TRADING") throw new Error(`${s} não está em negociação (${rules.status}).`);
        this.rules.set(s, rules);
        ok.push(s);
      } catch (err) {
        this.events.emit(s, "error", "warning", `Moeda fora do robô: ${(err as Error).message}`);
      }
    }
    if (ok.length === 0) throw new Error(`nenhuma destas moedas é negociada na Binance Futures: ${want.join(", ")}.`);
    return ok;
  }

  /**
   * Troca de moedas pelo painel, sem reiniciar. Prepara as novas por fora do ciclo (as posições continuam vigiadas) e só
   * larga uma moeda quando não há nada aberto nela.
   */
  private async syncSymbols(): Promise<void> {
    const want = this.wantedSymbols();
    const key = want.join();
    if (key === this.symbolsKey || this.symbolsBusy || Date.now() < this.symbolsRetryAt) return;
    this.symbolsBusy = true;
    try {
      const next = await this.loadSymbols(want);
      for (const s of next.filter((x) => !this.cfg.symbols.includes(x))) {
        this.fundingHistory.set(s, await loadFundingHistory(this.market, s, this.cfg.patternHistoryDays));
        for (const i of this.cfg.intervals) await this.loadPatternCombo(s, i);
      }
      const dropped = this.cfg.symbols.filter((s) => !next.includes(s));
      const held = dropped.filter((s) => this.positions.has(s) || this.guards.has(s) || this.reviews.has(s));
      if (held.length > 0) {
        this.symbolsRetryAt = Date.now() + 60_000;
        this.events.emit(held[0], "settings_applied", "warning", `Troca de moedas esperando a operação em ${held.join(", ")} terminar.`);
        return;
      }
      if (this.stopRequested) return;
      this.cfg.symbols = next;
      this.symbolsKey = key;
      for (const s of dropped) {
        this.patterns.forget(s);
        for (const i of this.cfg.intervals) this.lastCandle.delete(`${s}|${i}`);
      }
      this.events.emit(this.primarySymbol, "settings_applied", "info", `Moedas do robô agora: ${next.join(", ")}.`, { symbols: next });
      this.syncAutoEntry();
      await this.refreshEligibility();
    } catch (err) {
      this.symbolsRetryAt = Date.now() + 5 * 60_000;
      this.events.emit(this.primarySymbol, "error", "warning", `Não consegui trocar as moedas; sigo com ${this.cfg.symbols.join(", ")}: ${(err as Error).message}`);
    } finally {
      this.symbolsBusy = false;
    }
  }

  /**
   * Parado há mais que a janela (1 min): o robô deixa de consultar o painel. Para voltar é preciso
   * reiniciar o serviço (Railway) depois de usar Religar tudo no aplicativo.
   */
  isDormant(): boolean {
    if (!this.stopped || this.stoppedAt === null) return false;
    const dormant = Date.now() - this.stoppedAt > (this.worker?.stopPollWindowMs ?? STOP_POLL_WINDOW_MS);
    if (dormant && !this.dormantLogged) {
      this.dormantLogged = true;
      logger.warn("Parado há mais de 1 minuto: o robô deixou de consultar o painel. Para religar, use Religar tudo no aplicativo e reinicie o serviço no Railway.");
    }
    return dormant;
  }

  /** Estado atual do controle (o conector de mercado usa para parar a coleta junto). */
  /** Leitor de mercado pedido no painel (só sinaliza; não passa pelo robô). */
  get aiWatch() {
    return this.controlSource?.aiWatch ?? null;
  }

  get controlState(): ControlState {
    return this.control;
  }

  /** Modo em que este robô roda. */
  get mode(): BotConfig["mode"] {
    return this.cfg.mode;
  }

  /** Há posição aberta (ou em vigilância)? Trocar de modo nesse caso deixaria dinheiro sem dono. */
  hasExposure(): boolean {
    return this.positions.size > 0 || this.guards.size > 0;
  }

  /** Conta demo (só no Paper): grava saldo e resultado em aberto no Worker. */
  async persistDemo(): Promise<void> {
    await this.executor.persist?.();
  }

  /** Resumo para o painel: quem está trabalhando e em que estado. */
  snapshot() {
    const c = this.control;
    const state = this.stopped ? "stopped" : c.disconnect ? "disconnected" : c.halt === "emergency" ? "emergency" : c.halt === "pause" ? "paused" : "running";
    const strategies = this.activeStrategies().map((s) => s.id as string);
    if (this.settings.patternMemory.enabled) strategies.push(PATTERN_STRATEGY_ID);
    return {
      mode: this.cfg.mode,
      state: state as "running" | "paused" | "emergency" | "disconnected" | "stopped",
      symbols: [...this.cfg.symbols],
      intervals: [...this.cfg.intervals],
      strategies,
      openPositions: this.positions.size,
      ai: this.desk ? { names: this.desk.providers.map((p) => p.name), used: this.desk.used, max: this.desk.maxPerDay, error: this.desk.lastError, claude: { key: this.desk.claude !== null, usd: this.desk.claude?.budget.usd ?? null, limit: this.operation.claudeMaxUsd } } : null,
      positions: [...this.positions.values()].map((p) => ({
        symbol: p.symbol,
        direction: p.direction,
        quantity: Number(p.quantity),
        entryPrice: p.entryPrice,
        stop: Number(p.stopTrigger),
        target: Number(p.targetTrigger),
        interval: p.interval,
        strategyId: p.strategyId,
        openedAt: p.openedAt,
      })),
      startedAt: this.startedAt,
      latency: latency.snapshot(),
    };
  }

  /** Para o bot. Espera o ciclo em andamento terminar — nunca corta uma entrada entre a ordem e o stop. */
  async stop(): Promise<void> {
    this.stopRequested = true;
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    if (this.controlTimer) clearTimeout(this.controlTimer);
    if (this.earlyTimer) clearTimeout(this.earlyTimer);
    for (const t of this.manualTimers) clearTimeout(t);
    this.manualTimers.clear();
    for (const t of this.exitTimers.values()) clearTimeout(t);
    this.exitTimers.clear();
    this.clearAutoTimers();
    if (this.tickInFlight) await this.tickInFlight.catch(() => undefined);
  }

  /** Primeira ligação (ou religação) com a conta: modo de posição, saldo, dia de hoje e posições existentes. */
  private async connectAccount(atStartup: boolean): Promise<void> {
    if (this.cfg.mode !== "paper" && (await this.trading.isHedgeMode())) {
      throw new Error("A conta está em Hedge Mode. O bot exige One-way Mode (Binance Futures → Preferências → Modo de Posição).");
    }
    if (this.cfg.mode === "live") await this.checkKeyPermissions();
    // Conta demo: relê o saldo guardado e volta a acompanhar as posições simuladas que estavam abertas.
    const restored = (await this.executor.reload?.()) ?? [];
    const balance = await this.executor.balance();
    this.risk = createRiskState(balance, Date.now());
    if (this.cfg.mode !== "paper") await this.restoreTodayFromExchange(balance);
    for (const pos of restored) {
      registerOpen(this.risk, pos.symbol);
      this.positions.set(pos.symbol, pos);
      this.events.emit(pos.symbol, "reconciliation", "info", `Conta demo: posição simulada ${pos.direction} em ${pos.symbol} restaurada e voltou a ser acompanhada.`, { position: pos });
    }
    await this.reconcile(atStartup);
    this.accountReady = true;
  }

  /** Dinheiro real: chave que pode sacar ou tomar empréstimo (margem) é recusada — o robô não precisa de nenhuma das duas. */
  private async checkKeyPermissions(): Promise<void> {
    let k;
    try {
      k = await this.trading.keyPermissions();
    } catch (err) {
      this.events.emit(this.primarySymbol, "error", "warning", `Não consegui conferir as permissões da chave da Binance (${(err as Error).message}). Confira você: saque e margem precisam estar desligados.`);
      return;
    }
    const bad = [k.enableWithdrawals && "saque", k.enableMargin && "margem/empréstimo"].filter(Boolean);
    if (bad.length) throw new Error(`Chave da Binance RECUSADA: ela permite ${bad.join(" e ")}. Crie outra só com Leitura e Futuros.`);
    if (!k.ipRestrict) this.events.emit(this.primarySymbol, "error", "warning", "A chave da Binance aceita qualquer IP. Restrinja ao IP do Railway para ninguém mais conseguir usá-la.");
  }

  /** Entradas novas bloqueadas pelo aplicativo (pausa, emergência ou conta desconectada)? */
  private controlBlocksEntries(): string | null {
    if (this.control.stopAll) return "PARAR TUDO acionado no aplicativo — nenhuma operação.";
    if (this.control.disconnect) return "Conta desconectada pelo aplicativo — nenhuma operação.";
    if (this.control.halt === "emergency") return "Botão de emergência acionado — nenhuma operação.";
    if (this.control.halt === "pause") return "Robô pausado pelo aplicativo — nenhuma entrada nova.";
    return null;
  }

  private readonly manualSeen = new Set<string>();
  private readonly manualTimers = new Set<ReturnType<typeof setTimeout>>();
  private readonly exitTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private autoKey = "";
  private autoCfg: AutoEntryRequest | null = null;
  private autoTimer: ReturnType<typeof setTimeout> | null = null;
  private autoPreviewTimer: ReturnType<typeof setTimeout> | null = null;
  private autoDoneFor = 0;

  /**
   * Ordens MANUAIS do painel: abortar vale em qualquer modo; entrar, só na conta demo. Entrar agora, entrar num horário agendado (com saída agendada opcional) ou
   * fechar a posição. Cada pedido é executado no máximo uma vez; agendado é executado no horário exato.
   */
  private async handleManualOrders(): Promise<void> {
    const src = this.controlSource;
    if (!src || !this.accountReady) return; // conta ainda ligando: o pedido continua valendo e é visto no próximo ciclo
    const orders = src.pendingOrders().filter((o) => !this.manualSeen.has(o.id));
    for (const o of orders) {
      this.manualSeen.add(o.id);
      if (this.manualSeen.size > 500) this.manualSeen.delete(this.manualSeen.values().next().value as string);
      const wait = o.executeAt !== null ? o.executeAt - Date.now() : 0;
      if (wait > 0) {
        const t = setTimeout(() => {
          this.manualTimers.delete(t);
          void this.executeManual(o);
        }, wait);
        this.manualTimers.add(t);
      } else await this.executeManual(o);
    }
  }

  private async executeManual(o: ManualOrderRequest): Promise<void> {
    if (this.stopRequested) return;
    while (this.controlBusy) await new Promise((r) => setTimeout(r, 50));
    this.controlBusy = true;
    let result: { ok: boolean; message: string };
    try {
      if (this.tickInFlight) await this.tickInFlight.catch(() => undefined);
      result = o.action === "close" ? await this.runManualClose(o.symbol) : await this.runManualOrder(o);
    } catch (err) {
      result = { ok: false, message: `Erro ao executar a ordem manual: ${(err as Error).message}` };
    } finally {
      this.controlBusy = false;
    }
    if (!result.ok) this.events.emit(o.symbol, "entry_rejected", "info", `Ordem manual recusada: ${result.message}`, { manual: true, scheduled: o.executeAt !== null });
    await this.postManualResult(o.id, result);
  }

  /** ABORTAR: fecha a mercado a posição do símbolo (ou todas), em qualquer modo. Só as que o robô abriu ou acompanha. */
  private async runManualClose(symbol: string, reason = "manual"): Promise<{ ok: boolean; message: string }> {
    if (symbol === ALL_POSITIONS) {
      const open = [...this.positions.keys()];
      if (open.length === 0) return { ok: false, message: "não há operação aberta." };
      const done: Array<{ ok: boolean; message: string }> = [];
      // Uma falhar não pode deixar as outras abertas.
      for (const s of open) done.push(await this.runManualClose(s, reason).catch((err) => ({ ok: false, message: `${s}: ${(err as Error).message}` })));
      return { ok: done.every((d) => d.ok), message: done.map((d) => d.message).join(" | ") };
    }
    const pos = this.positions.get(symbol);
    if (!pos) return { ok: false, message: `não há posição aberta em ${symbol}.` };
    const rules = this.rules.get(symbol);
    if (!rules) return { ok: false, message: `regras de ${symbol} ainda não carregadas.` };
    const out = await this.executor.closeAtMarket(pos, rules, reason);
    this.finishClose(pos, out, Date.now());
    this.clearScheduledExit(symbol);
    if (!out.closed) return { ok: false, message: "a posição não pôde ser fechada agora; o robô tenta de novo no próximo ciclo." };
    return { ok: true, message: `${symbol} ${pos.direction} fechado${out.exitPrice ? ` a ${out.exitPrice.toFixed(2)}` : ""} · resultado ${out.resultUsd.toFixed(2)} USDT` };
  }

  /** Saída agendada: fecha a posição no horário marcado (a vela de entrada terminou, por exemplo). */
  private scheduleExit(symbol: string, exitAt: number, openedAt: number): void {
    this.clearScheduledExit(symbol);
    const t = setTimeout(() => {
      this.exitTimers.delete(symbol);
      void (async () => {
        while (this.controlBusy) await new Promise((r) => setTimeout(r, 50));
        this.controlBusy = true;
        try {
          if (this.tickInFlight) await this.tickInFlight.catch(() => undefined);
          const pos = this.positions.get(symbol);
          if (!pos || pos.openedAt !== openedAt) return; // já fechou por stop/alvo
          const r = await this.runManualClose(symbol, "saida_agendada");
          if (!r.ok) this.events.emit(symbol, "error", "warning", `Saída agendada não executou: ${r.message}`);
        } finally {
          this.controlBusy = false;
        }
      })();
    }, Math.max(0, exitAt - Date.now()));
    this.exitTimers.set(symbol, t);
  }

  private clearScheduledExit(symbol: string): void {
    const t = this.exitTimers.get(symbol);
    if (t) clearTimeout(t);
    this.exitTimers.delete(symbol);
  }

  private async runManualOrder(o: ManualOrderRequest, extra: Record<string, unknown> = {}): Promise<{ ok: boolean; message: string }> {
    const due = o.executeAt ?? o.createdAt;
    if (Date.now() - due > 120_000) return { ok: false, message: `pedido antigo (mais de 2 minutos ${o.executeAt ? "depois do horário agendado" : ""}): nada foi executado.` };
    if (this.cfg.mode !== "paper") return { ok: false, message: "entrada manual só existe no modo Paper." };
    if (!this.accountReady) return { ok: false, message: "a conta demo ainda não está ligada. Tente de novo em instantes." };
    const blocked = this.control.stopAll || this.control.disconnect || this.control.halt === "emergency";
    if (blocked) return { ok: false, message: "emergência, conta desconectada ou tudo parado." };
    if (extra.auto === true && this.control.halt === "pause") return { ok: false, message: "robô pausado: use Ligar robô para o programador entrar." };
    if (!this.cfg.symbols.includes(o.symbol)) return { ok: false, message: `o robô não acompanha ${o.symbol} (escolha em Moedas, no quadro do robô).` };
    if (!this.cfg.intervals.includes(o.interval) && !MANUAL_INTERVALS.includes(o.interval)) return { ok: false, message: `tempo ${o.interval} não suportado.` };
    if (this.positions.has(o.symbol) || this.guards.has(o.symbol)) return { ok: false, message: `já existe uma posição em ${o.symbol}. Espere fechar.` };
    if (this.positions.size + this.guards.size >= this.limits.maxOpenPositions) return { ok: false, message: "limite de posições abertas atingido." };
    const rules = this.rules.get(o.symbol);
    if (!rules) return { ok: false, message: `regras de ${o.symbol} ainda não carregadas.` };

    const candles = closedCandlesOnly(await this.market.klines(o.symbol, o.interval, 120), this.market.serverNow() - 1000);
    const [balance, ref] = await Promise.all([this.executor.balance(), this.executor.referencePrice(o.symbol)]);
    const planned = planManualEntry({
      symbol: o.symbol,
      interval: o.interval,
      direction: o.direction,
      valueUsd: o.valueUsd,
      entryPrice: ref,
      candles,
      rules,
      freeBalance: balance,
      maxLeverage: this.cfg.maxLeverage,
      now: Date.now(),
    });
    if (!planned.ok) return { ok: false, message: planned.reason };
    // Proteção do preço do clique: se o mercado andou contra você mais que a tolerância desde que você viu o preço, não entra.
    if (o.refPrice && o.refPrice > 0) {
      const tol = o.maxSlippagePct ?? 0.15;
      const moved = ((ref - o.refPrice) / o.refPrice) * 100 * (o.direction === "LONG" ? 1 : -1);
      if (moved > tol) {
        return { ok: false, message: `o preço andou ${moved.toFixed(3)}% contra você desde o clique (${o.refPrice} → ${ref}); limite ${tol}%. Nada foi executado.` };
      }
    }
    const costs = await this.measuredCosts(o.symbol, o.interval, ref, candles);
    const comp = this.compensate(planned.plan, o.direction, ref, rules, costs);
    if (!comp.ok) return { ok: false, message: `sem lucro depois dos atrasos — ${comp.reason}` };
    const plan = comp.plan;
    const signal = { ...planned.signal, takeProfit: Number(plan.targetTrigger) };
    const outcome = await this.executor.open(signal, plan, rules);
    if (!outcome.ok) return { ok: false, message: outcome.reason };
    this.recordSlippage(o.direction, ref, outcome.position.entryPrice);
    registerOpen(this.risk, o.symbol);
    this.positions.set(o.symbol, outcome.position);
    this.events.emit(o.symbol, "position_opened", "info", `${signal.direction} MANUAL aberto na conta demo (${o.valueUsd.toFixed(2)} USDT, ${o.interval}).`, {
      position: outcome.position,
      plan,
      reasons: signal.reasons,
      manual: true,
      costs: { ...costs, ref },
      ...extra,
    });
    if (o.exitAt !== null && o.exitAt > Date.now()) this.scheduleExit(o.symbol, o.exitAt, outcome.position.openedAt);
    const tookMs = Date.now() - due;
    return {
      ok: true,
      message:
        `${signal.direction} aberto a ${outcome.position.entryPrice.toFixed(2)} · stop ${plan.stopTrigger} · alvo ${plan.targetTrigger}` +
        `${comp.early ? " (antecipado pelos atrasos)" : ""} · tamanho ${plan.quantity} · custos+atrasos estimados ${costs.totalPct.toFixed(3)}% · ` +
        `${o.executeAt ? "horário→execução" : "pedido→execução"} ${(tookMs / 1000).toFixed(1)} s` +
        `${o.exitAt ? ` · saída agendada ${new Date(o.exitAt).toLocaleTimeString("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" })}` : ""}`,
    };
  }

  // ── Programador de entrada pela seta ─────────────────────────────────────

  private clearAutoTimers(): void {
    if (this.autoTimer) clearTimeout(this.autoTimer);
    if (this.autoPreviewTimer) clearTimeout(this.autoPreviewTimer);
    this.autoTimer = null;
    this.autoPreviewTimer = null;
  }

  /** Liga, troca ou desliga o programador conforme o painel (lido junto com o controle). */
  private syncAutoEntry(): void {
    const req = this.controlSource?.autoEntry ?? null;
    if (!this.marketReady && !this.stopped) return; // relógio da Binance ainda não sincronizado: agenda depois
    const want = req && this.cfg.mode === "paper" && !this.stopped && !this.stopRequested && this.cfg.symbols.includes(req.symbol) ? req : null;
    const key = want ? JSON.stringify(want) : "";
    if (key === this.autoKey) return;
    const wasOn = this.autoCfg !== null;
    this.clearAutoTimers();
    this.autoKey = key;
    this.autoCfg = want;
    if (!want) {
      if (wasOn) this.events.emit(this.primarySymbol, "auto_entry", "info", "Programador de entrada DESATIVADO: o robô não entra mais pela seta.", { stage: "disarmed" });
      else if (req && !this.cfg.symbols.includes(req.symbol)) this.events.emit(req.symbol, "auto_entry", "warning", `Programador: o robô não acompanha ${req.symbol} (escolha em Moedas, no quadro do robô).`, { stage: "disarmed" });
      return;
    }
    this.events.emit(
      want.symbol,
      "auto_entry",
      "info",
      `Programador de entrada ATIVADO: a cada vela de ${want.interval}, no fim da contagem, entra pela seta se a análise autorizar (${want.valueUsd.toFixed(2)} USDT${want.exitAtClose ? ", sai no fim da vela" : ""}).`,
      { stage: "armed", config: want }
    );
    this.scheduleAuto();
  }

  /** Agenda a próxima decisão para o último instante da vela atual (relógio da Binance). */
  private scheduleAuto(): void {
    const cfg = this.autoCfg;
    if (!cfg || this.stopRequested) return;
    const ms = INTERVAL_MS[cfg.interval];
    const serverNow = this.market.serverNow();
    const lead = decisionLeadMs(latency.p95("rest", 300));
    let boundary = nextBoundary(serverNow, ms);
    while (boundary - lead - serverNow < 200 || boundary <= this.autoDoneFor) boundary += ms;
    const key = this.autoKey;
    this.autoTimer = setTimeout(() => void this.runAuto(key, boundary), boundary - lead - serverNow);
    const previewAt = boundary - previewLeadMs(ms);
    if (previewAt - serverNow > 500) this.autoPreviewTimer = setTimeout(() => void this.previewAuto(key, boundary), previewAt - serverNow);
  }

  /** Vela que está terminando (tratada como fechada com o preço deste instante) + as anteriores, e as setas das estratégias. */
  private async readArrows(cfg: AutoEntryRequest, boundary: number): Promise<{ candidates: ArrowCandidate[]; price: number | null; problem: string | null }> {
    const ms = INTERVAL_MS[cfg.interval];
    const raw = await this.market.klines(cfg.symbol, cfg.interval, KLINES);
    const candles = raw.filter((c) => c.openTime < boundary);
    const last = candles[candles.length - 1];
    if (!last || last.openTime !== boundary - ms) return { candidates: [], price: null, problem: "a vela atual não veio da Binance a tempo" };
    const fundingRate = await this.fundingRate(cfg.symbol);
    const enabled = new Set(this.activeStrategies().map((s) => s.id as string));
    const candidates: ArrowCandidate[] = [];
    for (const strategyId of this.cfg.strategies) {
      if (!enabled.has(strategyId)) continue;
      const strategy = strategyById(strategyId)!;
      const signal = strategy.detect(candles.slice(-strategy.lookback), { symbol: cfg.symbol, interval: cfg.interval, fundingRate });
      if (!signal) continue;
      candidates.push({
        strategyId,
        strategyName: signal.strategyName,
        direction: signal.direction,
        approved: this.eligible.has(comboKey(cfg.symbol, cfg.interval, strategyId)),
        reason: signal.reasons[0] ?? null,
      });
    }
    return { candidates, price: last.close, problem: null };
  }

  /** Prévia (~20 s antes): mostra no painel para onde a seta aponta agora. A decisão vale só no último instante. */
  private async previewAuto(key: string, boundary: number): Promise<void> {
    const cfg = this.autoCfg;
    if (!cfg || key !== this.autoKey || this.stopped) return;
    try {
      const { candidates, price, problem } = await this.readArrows(cfg, boundary);
      if (problem) return;
      const d = decideArrow(candidates, cfg.requireApproved);
      const arrow = d.direction === "LONG" ? "▲ COMPRA" : d.direction === "SHORT" ? "▼ VENDA" : "sem seta";
      this.events.emit(cfg.symbol, "auto_entry", "info", `Prévia da seta (${cfg.interval}): ${arrow}. Decisão final no último instante da vela.`, {
        stage: "preview",
        interval: cfg.interval,
        entryAt: boundary,
        direction: d.direction,
        authorized: d.authorized,
        reason: d.reason,
        price,
        candidates,
      });
    } catch {
      /* prévia é só informativa */
    }
  }

  /** Fim da contagem: decide com o preço do último instante e, se autorizado, entra pela seta na abertura da vela seguinte. */
  private async runAuto(key: string, boundary: number): Promise<void> {
    const cfg = this.autoCfg;
    if (!cfg || key !== this.autoKey) return;
    this.autoDoneFor = boundary;
    const ms = INTERVAL_MS[cfg.interval];
    const base = { stage: "decision", interval: cfg.interval, entryAt: boundary, candleOpenTime: boundary - ms };
    const report = (entered: boolean, message: string, data: Record<string, unknown>) =>
      this.events.emit(cfg.symbol, "auto_entry", "info", message, { ...base, entered, ...data });
    try {
      const pre = this.stopped
        ? "tudo parado"
        : this.controlBlocksEntries() ?? (!this.accountReady ? "a conta demo ainda não está ligada" : this.positions.has(cfg.symbol) || this.guards.has(cfg.symbol) ? `já existe uma posição em ${cfg.symbol}` : null);
      if (pre) {
        report(false, `Programador (${cfg.interval}): não entrou — ${pre.replace(/\.$/, "")}.`, { direction: null, authorized: false, reason: pre });
        return;
      }
      const { candidates, price, problem } = await this.readArrows(cfg, boundary);
      const offsetMs = this.market.serverNow() - boundary; // negativo = decidiu antes do fechamento
      if (problem) {
        report(false, `Programador (${cfg.interval}): não entrou — ${problem}.`, { direction: null, authorized: false, reason: problem, offsetMs });
        return;
      }
      const d = decideArrow(candidates, cfg.requireApproved);
      if (offsetMs > AUTO_LATE_MS) {
        const why = `análise terminou ${offsetMs} ms depois do fim da vela (Binance lenta): não é mais o último instante.`;
        report(false, `Programador (${cfg.interval}): não entrou — ${why}`, { direction: d.direction, authorized: false, reason: why, offsetMs, price, candidates });
        return;
      }
      if (!d.authorized) {
        report(false, `Programador (${cfg.interval}): ${d.reason}`, { direction: d.direction, authorized: false, reason: d.reason, offsetMs, price, candidates });
        return;
      }
      // Autorizado: entra quando a contagem termina (abertura da vela seguinte).
      const wait = boundary - this.market.serverNow();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      if (key !== this.autoKey) {
        report(false, "Programador desativado durante a contagem: não entrou.", { direction: d.direction, authorized: false, reason: "desativado", offsetMs, price, candidates });
        return;
      }
      const order: ManualOrderRequest = {
        id: `auto-${boundary}`,
        symbol: cfg.symbol,
        direction: d.direction,
        valueUsd: cfg.valueUsd,
        interval: cfg.interval,
        createdAt: Date.now(),
        refPrice: price,
        maxSlippagePct: cfg.maxSlippagePct,
        action: "open",
        executeAt: boundary,
        exitAt: cfg.exitAtClose ? boundary + ms - EXIT_BEFORE_CLOSE_MS : null,
      };
      while (this.controlBusy) await new Promise((r) => setTimeout(r, 20));
      this.controlBusy = true;
      let r: { ok: boolean; message: string };
      try {
        if (this.tickInFlight) await this.tickInFlight.catch(() => undefined);
        r = await this.runManualOrder(order, { auto: true, strategyId: d.chosen.strategyId });
      } catch (err) {
        r = { ok: false, message: (err as Error).message };
      } finally {
        this.controlBusy = false;
      }
      report(r.ok, `Programador (${cfg.interval}): ${r.ok ? "ENTROU" : "autorizado, mas não entrou"} ${d.direction === "LONG" ? "▲ COMPRA" : "▼ VENDA"} — ${r.message}`, {
        direction: d.direction,
        authorized: true,
        reason: d.reason,
        result: r.message,
        offsetMs,
        price,
        candidates,
      });
    } catch (err) {
      report(false, `Programador (${cfg.interval}): erro na análise — ${(err as Error).message}`, { direction: null, authorized: false, reason: (err as Error).message });
    } finally {
      if (key === this.autoKey) this.scheduleAuto();
    }
  }

  private async postManualResult(id: string, r: { ok: boolean; message: string }): Promise<void> {
    if (!this.worker) return;
    try {
      await (this.worker.fetchImpl ?? fetch)(`${this.worker.workerUrl}/api/ingest/paper-orders/result`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${this.worker.token}` },
        body: JSON.stringify({ id, status: r.ok ? "done" : "rejected", message: r.message.slice(0, 480) }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch (err) {
      logger.warn("Não consegui devolver o resultado da entrada manual ao Worker", { error: (err as Error).message });
    }
  }

  /**
   * Leitura do painel em cadeia: a cada 10 s normalmente; a cada 2 s enquanto alguém está com o painel aberto (a entrada
   * manual sai em ~1–2 s em vez de ~5–10 s).
   */
  private scheduleControlPoll(): void {
    if (this.stopRequested) return;
    const fixed = this.worker?.controlPollMs;
    const seen = this.controlSource?.appSeenAt ?? null;
    const fast = seen !== null && Date.now() - seen < APP_SEEN_FRESH_MS;
    let delay = fixed ?? (fast ? FAST_CONTROL_POLL_MS : CONTROL_POLL_MS);
    // Operação agendada chegando: busca ~25 s antes do horário (mesmo com o painel fechado).
    const next = this.controlSource?.nextOrderAt ?? null;
    if (fixed === undefined && next !== null) {
      const until = next - 25_000 - Date.now();
      if (until < delay) delay = Math.max(500, until);
    }
    this.controlTimer = setTimeout(() => {
      void this.pollControl().finally(() => this.scheduleControlPoll());
    }, delay);
  }

  /** Spread atual (ask − bid) em % do preço, pelo livro real. 0 se não deu para ler. */
  private async spreadPct(symbol: string): Promise<number> {
    try {
      const b = await this.market.depth(symbol, 5);
      const bid = b.bids[0]?.[0];
      const ask = b.asks[0]?.[0];
      if (bid > 0 && ask >= bid) return ((ask - bid) / ((ask + bid) / 2)) * 100;
    } catch {
      /* sem livro: spread desconhecido */
    }
    return 0;
  }

  /** Custos e atrasos MEDIDOS para entrar agora (taxa, spread, deslocamento do preço durante a viagem da ordem). */
  private async measuredCosts(symbol: string, interval: string, ref: number, candles?: Candle[]): Promise<CostEstimate & { inputs: Record<string, number> }> {
    const cs = candles ?? this.recentCandles.get(`${symbol}|${interval}`) ?? [];
    const atr = averageTrueRange(cs.slice(-30), 14);
    const volPctPerMin = volPerMinuteFromAtr(atr, INTERVAL_MS[interval] ?? 900_000, ref);
    const spreadPct = await this.spreadPct(symbol);
    const paper = this.cfg.mode === "paper";
    // Paper: a "ordem" é a leitura do livro real (ida e volta REST). Testnet/Real: envio → resposta da ordem a mercado.
    const entryLatencyMs = paper ? latency.p95("rest", 300) : latency.p95("order", 400);
    // Saída: alvo/stop ficam na própria Binance (disparam lá); conta o atraso do stream. No Paper, a leitura REST.
    const exitLatencyMs = paper ? latency.p95("rest", 300) : latency.p95("stream", 250);
    const slip = latency.stat("slippage");
    const measuredSlippagePct = slip.n >= 5 && slip.p95 !== null ? Math.max(0, slip.p95) : 0;
    const costs = estimateCosts({ volPctPerMin, entryLatencyMs, exitLatencyMs, spreadPct, feePctPerSide: FEE_PCT_PER_SIDE, measuredSlippagePct });
    return { ...costs, inputs: { volPctPerMin, entryLatencyMs, exitLatencyMs, spreadPct, measuredSlippagePct } };
  }

  /**
   * Compensação de atrasos: recusa se o lucro esperado não cobre custos + atrasos medidos e antecipa o alvo pelo tanto que a
   * saída pode escorregar além do que o backtest supõe ("sair antes, com lucro").
   */
  private compensate(plan: OrderPlan, direction: "LONG" | "SHORT", ref: number, rules: SymbolRules, costs: CostEstimate): { ok: true; plan: OrderPlan; early: boolean } | { ok: false; reason: string } {
    const rewardPct = (Math.abs(Number(plan.targetTrigger) - ref) / ref) * 100;
    const problem = netEdgeProblem(rewardPct, plan.riskPct, costs);
    if (problem) return { ok: false, reason: problem };
    const target = earlyTarget(direction, Number(plan.targetTrigger), costs, FEE_PCT_PER_SIDE, BACKTEST_EXIT_SLIPPAGE_PCT);
    if (target === Number(plan.targetTrigger)) return { ok: true, plan, early: false };
    const fitted = fitTriggerPrice(rules, target, "target", direction);
    const stillAhead = direction === "LONG" ? Number(fitted) > ref : Number(fitted) < ref;
    if (!stillAhead || fitted === plan.targetTrigger) return { ok: true, plan, early: false };
    return { ok: true, plan: { ...plan, targetTrigger: fitted }, early: true };
  }

  private recordSlippage(direction: "LONG" | "SHORT", ref: number, fill: number): void {
    if (ref > 0 && fill > 0) latency.add("slippage", ((fill - ref) / ref) * 100 * (direction === "LONG" ? 1 : -1));
  }

  /** Próximo ciclo: no máximo 20 s, mas logo após o fechamento de qualquer vela acompanhada (entra o quanto antes). */
  private nextTickDelay(): number {
    const now = this.market.serverNow();
    let next = LOOP_MS;
    const extra = [...this.positions.values()].map((p) => p.interval).filter((i) => !this.cfg.intervals.includes(i));
    for (const i of [...this.cfg.intervals, ...new Set(extra)]) {
      const ms = INTERVAL_MS[i];
      if (!ms) continue;
      const barOpen = Math.floor(now / ms) * ms;
      const wait = barOpen + ms + CLOSE_GRACE_MS - now;
      if (wait > 0 && wait < next) next = wait;
      // A vela acabou de fechar e ainda falta em algum par: insiste em vez de esperar o ciclo de 20 s.
      const missing = this.cfg.intervals.includes(i) && this.cfg.symbols.some((s) => (this.lastCandle.get(`${s}|${i}`) ?? 0) < barOpen - 1);
      if (missing && now - barOpen < CLOSE_RETRY_WINDOW_MS) next = Math.min(next, CLOSE_RETRY_MS);
      // Pontos de checagem da vela em movimento (ex.: 5 e 10 min da vela de 15 min).
      for (const k of EARLY_CHECKPOINTS[i] ?? []) {
        const w = barOpen + k * 60_000 + CLOSE_GRACE_MS - now;
        if (w > 0 && w < next) next = w;
      }
    }
    return Math.max(250, next);
  }

  /** Lê o controle no Worker e, se mudou, aplica. Nunca roda duas vezes ao mesmo tempo. */
  private async pollControl(): Promise<void> {
    if (!this.controlSource || this.controlBusy) return;
    if (this.isDormant()) {
      const wake = this.worker?.stopWakeMs ?? 0;
      if (!(wake > 0 && Date.now() - this.lastWakeAt >= wake)) return; // nenhuma pergunta ao painel
      this.lastWakeAt = Date.now();
    }
    const { changed, errors } = await this.controlSource.refresh();
    if (errors?.length && Date.now() - this.settingsErrorAt > 30 * 60_000 && this.control.halt !== "none") {
      // Só avisa se já havia bloqueio: manter o bloqueio por falha de rede é o comportamento seguro, mas precisa estar visível.
      this.settingsErrorAt = Date.now();
      this.events.emit(this.primarySymbol, "error", "warning", `Não foi possível ler o controle do aplicativo (${errors.join("; ")}). O robô mantém o último estado: ${this.control.halt}.`);
    }
    if (!this.stopped) await this.handleManualOrders();
    this.syncAutoEntry();
    if (!changed) return;
    this.controlBusy = true;
    try {
      if (this.tickInFlight) await this.tickInFlight.catch(() => undefined);
      await this.applyControl(this.controlSource.get());
    } catch (err) {
      this.events.emit(this.primarySymbol, "error", "critical", `Falha ao aplicar o controle do aplicativo: ${(err as Error).message}`);
    } finally {
      this.controlBusy = false;
      if (this.running) {
        // Age já, sem esperar o próximo ciclo — e sem criar uma segunda cadeia de ciclos.
        if (this.timer) clearTimeout(this.timer);
        void this.tick();
      }
    }
  }

  private async applyControl(next: ControlState): Promise<void> {
    const prev = this.control;
    this.control = next;
    const sym = this.primarySymbol;
    // Só o modo mudou (quem troca de robô é o connector): nada a aplicar aqui.
    if (prev.halt === next.halt && prev.disconnect === next.disconnect && prev.stopAll === next.stopAll) return;
    if (next.stopAll) {
      this.events.emit(sym, "control_applied", "critical", "PARAR TUDO acionado no aplicativo: fechando as posições do robô, largando a conta e parando de ler candles.", { control: next });
      await this.flattenOwnPositions();
      if (this.accountReady) await this.reconcile(); // posições alheias saem com stop garantido antes de largar a conta
      this.accountReady = false;
      this.stopped = true;
      this.stoppedAt = Date.now();
      this.dormantLogged = false;
      this.events.emit(sym, "control_applied", "warning", "TUDO PARADO: sem leitura de candles, sem conta e sem envio de dados. Para voltar, use Religar tudo no aplicativo.", { control: next });
      return;
    }
    if (this.stopped) {
      // Saindo do PARAR TUDO: religa a leitura de mercado antes de qualquer outra coisa.
      this.stopped = false;
      this.stoppedAt = null;
      try {
        await this.initMarket();
      } catch (err) {
        this.stopped = true;
        this.stoppedAt = Date.now();
        throw err;
      }
    }
    if (next.disconnect) {
      this.events.emit(sym, "control_applied", "critical", "Conta DESCONECTADA pelo aplicativo: fechando as posições do robô e parando de usar a conta.", { control: next });
      await this.flattenOwnPositions();
      if (this.accountReady) await this.reconcile(); // posições alheias saem com stop garantido antes de largar a conta
      this.accountReady = false;
      this.events.emit(sym, "control_applied", "warning", "Conta desconectada. O robô segue só observando o mercado. Para voltar, use Reconectar no aplicativo.", { control: next });
      return;
    }
    if (next.halt === "emergency") {
      this.events.emit(sym, "control_applied", "critical", "EMERGÊNCIA acionada no aplicativo: entradas bloqueadas e posições do robô sendo fechadas a mercado.", { control: next });
      await this.flattenOwnPositions();
      return;
    }
    if (next.halt === "pause") {
      this.events.emit(sym, "control_applied", "warning", "Robô PAUSADO pelo aplicativo: nenhuma entrada nova. Posições abertas seguem protegidas e acompanhadas.", { control: next });
      return;
    }
    // Liberado
    if ((prev.disconnect || prev.stopAll) && !this.accountReady) {
      await this.connectAccount(false);
      this.events.emit(sym, "control_applied", "info", "Conta reconectada e robô liberado pelo aplicativo.", { control: next });
    } else {
      this.events.emit(sym, "control_applied", "info", "Robô liberado pelo aplicativo: voltou a operar normalmente.", { control: next });
    }
  }

  /**
   * Fecha a mercado as posições que o PRÓPRIO robô abriu. Posições de
   * outra origem (abertas à mão na Binance) não são tocadas — só ficam
   * garantidas com stop —, como em todo o resto do robô.
   */
  private async flattenOwnPositions(reason = "emergencia"): Promise<void> {
    const now = Date.now();
    for (const [symbol, pos] of [...this.positions]) {
      if (reason === "fim_do_horario" && pos.strategyId === "manual") continue;
      try {
        const out = await this.executor.closeAtMarket(pos, this.rules.get(symbol)!, reason);
        this.finishClose(pos, out, now);
      } catch (err) {
        this.events.emit(symbol, "protection_failed", "critical", `Não consegui fechar ${symbol} (${reason}): ${(err as Error).message}. O stop na Binance continua valendo — confira na corretora.`);
      }
    }
    const others = [...this.guards.keys()];
    if (others.length > 0 && reason === "emergencia") {
      this.events.emit(this.primarySymbol, "control_applied", "warning", `Posição(ões) sem dono claro (${others.join(", ")}) NÃO foram fechadas pelo robô — seguem só com o stop. Confira na Binance.`);
    }
  }

  /**
   * Recupera da Binance o que aconteceu HOJE (UTC) para que um reinício
   * não zere as travas: resultado do dia, nº de operações encerradas,
   * horário da última perda (pausa pós-perda) e saldo de início do dia.
   * Operações = grupos de REALIZED_PNL do mesmo símbolo dentro de 60 s.
   */
  private async restoreTodayFromExchange(balance: number): Promise<void> {
    const midnight = Date.parse(`${utcDayKey(Date.now())}T00:00:00Z`);
    const sum = summarizeIncomeToday(await this.trading.incomeSince(midnight), this.cfg.symbols);
    const realizedToday = sum.realizedToday;
    this.risk.realizedToday = realizedToday;
    this.risk.tradesToday = sum.closedTrades;
    this.risk.lastLossAt = sum.lastLossAt;
    this.risk.dayStartBalance = balance - realizedToday;
    if (sum.rowCount > 0) {
      this.events.emit(
        this.primarySymbol,
        "reconciliation",
        "info",
        `Dia recuperado da Binance: resultado ${realizedToday.toFixed(2)} ${this.cfg.quoteAsset}, ${sum.closedTrades} operação(ões) encerrada(s).`
      );
    }
  }

  /**
   * Toda posição na Binance que o bot não está gerenciando vira uma ficha
   * de vigilância: ela recebe stop (o original, se existir; senão um stop
   * de emergência a ORPHAN_STOP_PCT), conta no limite de posições e
   * bloqueia o símbolo. Se for do próprio bot (ids reconhecidos, ex.: após
   * reinício), volta a ser gerenciada. Símbolo zerado tem ordens
   * condicionais órfãs removidas — uma closePosition antiga fecharia a
   * próxima posição.
   */
  private async reconcile(atStartup = false): Promise<void> {
    for (const symbol of this.cfg.symbols) {
      if (this.positions.has(symbol) || this.guards.has(symbol)) continue;
      let amount: number;
      try {
        amount = await this.executor.existingPositionAmount(symbol);
      } catch {
        continue; // tenta de novo no próximo ciclo
      }
      if (amount !== 0) {
        this.addGuard({
          symbol,
          origin: atStartup ? "restart" : "orphan",
          direction: null,
          stopTrigger: null,
          targetTrigger: null,
          baseId: `tbg-${symbol.toLowerCase().slice(0, 8)}-${Date.now().toString(36)}`.slice(0, 26),
          interval: null,
          strategyId: null,
          signalCloseTime: null,
          createdAt: Date.now(),
          incomeFromMs: this.trading.serverNow() - 2000,
          flatChecks: 0,
          stopAttempts: 0,
        }, atStartup
          ? `posição de ${amount} já existia ao iniciar o bot — verificando stop e origem.`
          : `posição de ${amount} encontrada na Binance que o bot não estava gerenciando — verificando stop.`);
        continue;
      }
      await this.executor.cleanupFlatSymbol(symbol);
    }
    await this.runGuards();
  }

  private addGuard(ticket: GuardTicket, reason: string): void {
    this.guards.set(ticket.symbol, ticket);
    this.risk.blockedSymbols.set(ticket.symbol, reason);
    this.risk.openSymbols.add(ticket.symbol); // conta no limite de posições simultâneas
    this.events.emit(ticket.symbol, "reconciliation", ticket.origin === "entry" ? "critical" : "warning", `Símbolo sob vigilância: ${reason}`);
  }

  /** Alerta repetido no máximo a cada 2 min por símbolo (sem inundar o painel). */
  private throttledAlert(symbol: string, severity: "warning" | "critical", message: string): void {
    const last = this.guardAlertAt.get(symbol) ?? 0;
    if (Date.now() - last < 120_000) return;
    this.guardAlertAt.set(symbol, Date.now());
    this.events.emit(symbol, "protection_failed", severity, message);
  }

  private async runGuards(): Promise<void> {
    for (const [symbol, ticket] of [...this.guards]) {
      const rules = this.rules.get(symbol);
      if (!rules) continue;
      let out;
      try {
        out = await this.executor.guard(ticket, rules, this.cfg.orphanStopPct);
      } catch (err) {
        this.throttledAlert(symbol, "warning", `Vigilância de ${symbol} falhou neste ciclo: ${(err as Error).message}`);
        continue;
      }
      if ((out.kind === "pending" || out.kind === "protected") && out.notice) {
        // O robô agiu nesta rodada: avisa já (não espera o alerta de 2 min).
        this.events.emit(symbol, "reconciliation", "warning", out.notice);
      }
      if (out.kind === "pending") {
        // Incerteza longa numa entrada = alguém precisa olhar.
        if (Date.now() - ticket.createdAt > 120_000) this.throttledAlert(symbol, "critical", `${symbol}: ${out.message} (há ${Math.round((Date.now() - ticket.createdAt) / 60_000)} min).`);
        continue;
      }
      if (out.kind === "unprotected") {
        this.throttledAlert(symbol, "critical", out.message);
        continue;
      }
      if (out.kind === "protected" && out.position && !this.cfg.intervals.includes(out.position.interval)) {
        // Posição do robô num tempo gráfico que não está mais ligado: só vigia.
        if (!this.guardAlertAt.has(symbol)) this.throttledAlert(symbol, "warning", `Posição recuperada em ${out.position.interval}, que não está em BOT_INTERVALS: protegida pelo stop, mas não gerenciada.`);
        continue;
      }
      if (out.kind === "protected" && !out.position) {
        if (!this.guardAlertAt.has(symbol)) this.throttledAlert(symbol, "warning", out.message);
        continue; // segue vigiando até a posição fechar
      }
      // Concluída: zerada ou assumida.
      this.guards.delete(symbol);
      this.guardAlertAt.delete(symbol);
      this.risk.blockedSymbols.delete(symbol);
      if (out.kind === "flat") {
        if (out.resultUsd !== null) {
          registerClose(this.risk, symbol, out.resultUsd, Date.now());
          this.events.emit(symbol, "position_closed", out.resultUsd >= 0 ? "info" : "warning",
            `Posição vigiada encerrada: resultado real ${out.resultUsd.toFixed(2)} ${this.cfg.quoteAsset}. Símbolo liberado.`,
            { resultUsd: out.resultUsd, exitReason: "vigilancia", strategyId: ticket.strategyId, interval: ticket.interval });
        } else {
          this.risk.openSymbols.delete(symbol);
          this.events.emit(symbol, "reconciliation", "info", "Confirmado: símbolo zerado e sem ordens pendentes. Liberado.");
        }
      } else if (out.position) {
        this.positions.set(symbol, out.position);
        this.events.emit(symbol, "position_opened", "info", out.message, { position: out.position });
      }
    }
  }

  private async refreshEligibility(): Promise<void> {
    const sym = this.primarySymbol;
    if (!this.cfg.requireEligibility) {
      this.eligible = new Set(
        this.cfg.symbols.flatMap((s) => this.cfg.intervals.flatMap((i) => this.cfg.strategies.map((st) => comboKey(s, i, st))))
      );
      this.eligibilityAt = Date.now();
      this.events.emit(sym, "eligibility_report", "warning", "REQUIRE_ELIGIBILITY=false: operando sem backtest (só permitido em papel).");
      return;
    }

    let report: EligibilityReport;
    try {
      report = await buildEligibilityReport(this.market, {
        symbols: this.cfg.symbols,
        intervals: this.cfg.intervals,
        days: this.cfg.backtestDays,
        strategies: this.cfg.strategies.map((id) => strategyById(id)!),
        config: { ...DEFAULT_BACKTEST_CONFIG },
      });
    } catch (err) {
      // Sem backtest atualizado, nada é elegível — falha para o lado seguro.
      this.eligible = new Set();
      this.eligibilityAt = Date.now();
      this.events.emit(sym, "error", "warning", `Backtest de elegibilidade falhou; nenhuma operação até o próximo: ${(err as Error).message}`);
      return;
    }

    this.eligible = new Set(report.results.filter((r) => r.eligible).map((r) => comboKey(r.symbol, r.interval, r.strategyId)));
    this.eligibilityAt = Date.now();
    this.events.emit(
      sym,
      "eligibility_report",
      "info",
      `Backtest de ${report.days} dias concluído: ${this.eligible.size} de ${report.results.length} combinações elegíveis.`,
      {
        days: report.days,
        generatedAt: report.generatedAt,
        combosTested: report.combosTested,
        rules: report.rules,
        results: report.results.map((r) => ({
          symbol: r.symbol,
          interval: r.interval,
          strategyId: r.strategyId,
          strategyName: r.strategyName,
          eligible: r.eligible,
          reason: r.reason,
          validation: r.validation,
          development: r.development,
        })),
      }
    );
  }

  /**
   * Teste da ENTRADA COM A VELA EM MOVIMENTO com velas de 1 min reais da Binance (roda aqui, no Railway).
   * Só as combinações aprovadas podem entrar antes do fechamento — e só com a opção ligada no aplicativo.
   */
  private async refreshEarly(): Promise<void> {
    if (this.earlyRunning || this.stopRequested) return;
    this.earlyRunning = true;
    const sym = this.primarySymbol;
    try {
      const funding = new Map<string, (t: number) => number | undefined>();
      for (const s of this.cfg.symbols) funding.set(s, makeFundingLookup(await loadFundingHistory(this.market, s, this.cfg.earlyBacktestDays)));
      const report = await buildEarlyReport(this.market, {
        symbols: this.cfg.symbols,
        intervals: this.cfg.intervals,
        days: this.cfg.earlyBacktestDays,
        strategies: this.cfg.strategies.map((id) => strategyById(id)!),
        fundingAt: (s) => funding.get(s) ?? (() => undefined),
      });
      this.earlyEligible = new Set(report.results.filter((r) => r.eligible).map((r) => comboKey(r.symbol, r.interval, r.strategyId)));
      this.events.emit(
        sym,
        "early_report",
        "info",
        `Teste da vela em movimento (${report.days} dias, velas de 1 min reais): ${this.earlyEligible.size} de ${report.results.length} combinações aprovadas.`,
        {
          days: report.days,
          generatedAt: report.generatedAt,
          checkpoints: report.checkpoints,
          minuteCandles: report.minuteCandles,
          combosTested: report.combosTested,
          results: report.results.map((r) => ({
            symbol: r.symbol,
            interval: r.interval,
            strategyId: r.strategyId,
            strategyName: r.strategyName,
            eligible: r.eligible,
            reason: r.reason,
            validation: r.validation,
            development: r.development,
          })),
        }
      );
    } catch (err) {
      this.earlyEligible = new Set(); // sem teste atualizado, nada entra antes do fechamento
      this.events.emit(sym, "error", "warning", `Teste da vela em movimento falhou; nenhuma entrada antecipada até o próximo: ${(err as Error).message}`);
    } finally {
      this.earlyRunning = false;
      if (!this.stopRequested) this.earlyTimer = setTimeout(() => void this.refreshEarly(), ELIGIBILITY_REFRESH_MS);
    }
  }

  /**
   * Vela EM MOVIMENTO: nos pontos de checagem (5 e 10 min da vela de 15 min; 20 e 40 min da de 1 h) monta a vela parcial
   * com as velas de 1 min reais e roda as estratégias. Dispara → "pré-sinal" no painel. Se a combinação foi aprovada no
   * teste com 1 min e a opção estiver ligada, entra já (mesmas travas de risco, custos e atrasos de sempre).
   */
  private async checkEarly(symbol: string, interval: string, now: number): Promise<void> {
    const checkpoints = EARLY_CHECKPOINTS[interval];
    const ms = INTERVAL_MS[interval];
    if (!checkpoints || !ms) return;
    const serverNow = this.market.serverNow();
    const barOpen = Math.floor(serverNow / ms) * ms;
    const elapsedMin = Math.floor((serverNow - barOpen) / 60_000);
    const closed = (this.recentCandles.get(`${symbol}|${interval}`) ?? []).filter((c) => c.closeTime < barOpen);
    if (closed.length === 0) return;
    const enabled = new Set(this.activeStrategies().map((s) => s.id as string));
    for (const k of checkpoints) {
      if (elapsedMin < k) continue;
      const seenKey = `${symbol}|${interval}|${barOpen}|${k}`;
      if (this.earlySeen.has(seenKey)) continue;
      this.earlySeen.add(seenKey);
      if (this.earlySeen.size > 500) this.earlySeen.delete(this.earlySeen.values().next().value as string);
      const minutes = (await this.market.klines(symbol, "1m", k + 2, barOpen)).filter((c) => c.closeTime < serverNow);
      const partial = partialBar(new Map(minutes.map((c) => [c.openTime, c])), barOpen, k);
      if (!partial) continue;
      const fundingRate = await this.fundingRate(symbol);
      for (const strategyId of this.cfg.strategies) {
        if (!enabled.has(strategyId)) continue;
        const strategy = strategyById(strategyId)!;
        const signal = detectEarly(strategy, closed, partial, symbol, interval, fundingRate);
        if (!signal) continue;
        const key = comboKey(symbol, interval, strategyId);
        const validated = this.earlyEligible.has(key);
        const tradedKey = `${symbol}|${interval}|${barOpen}|${strategyId}`;
        if (this.earlyTraded.has(tradedKey)) continue;
        this.events.emit(symbol, "pre_signal", "info", `Pré-sinal ${signal.direction} (${signal.strategyName}) com a vela de ${interval} em movimento (${k} min).`, {
          interval,
          direction: signal.direction,
          strategyId,
          strategyName: signal.strategyName,
          candleOpenTime: barOpen,
          checkpointMin: k,
          price: partial.close,
          entryReference: signal.entryReference,
          stopLoss: signal.stopLoss,
          takeProfit: signal.takeProfit,
          validated,
          reason: signal.reasons[0] ?? null,
        });
        if (!validated || !this.operation.earlyEntry || this.positions.has(symbol)) continue;
        this.earlyTraded.add(tradedKey);
        if (this.earlyTraded.size > 500) this.earlyTraded.delete(this.earlyTraded.values().next().value as string);
        await this.tryEnter({ ...signal, candleCloseTime: partial.closeTime }, now);
        return; // uma entrada por vela
      }
    }
  }

  private async fundingRate(symbol: string): Promise<number | undefined> {
    const cached = this.fundingCache.get(symbol);
    if (cached && Date.now() - cached.at < FUNDING_CACHE_MS) return cached.rate;
    // Mesma fonte do backtest: última taxa LIQUIDADA.
    const rows = await this.market.fundingHistory(symbol, undefined, undefined, 1);
    const latest = rows[rows.length - 1];
    const rate = latest?.fundingRate;
    this.fundingCache.set(symbol, { at: Date.now(), rate });
    // Mantém o histórico usado pela memória de padrões em dia.
    const hist = this.fundingHistory.get(symbol) ?? [];
    if (latest && (hist.length === 0 || latest.fundingTime > hist[hist.length - 1].fundingTime)) hist.push(latest);
    this.fundingHistory.set(symbol, hist);
    return rate;
  }

  private tick(): Promise<void> {
    const p = this.tickBody();
    this.tickInFlight = p;
    return p;
  }

  private async tickBody(): Promise<void> {
    if (!this.running) return;
    try {
      if (this.controlBusy) return; // aplicando um comando do aplicativo; o ciclo volta logo depois
      if (this.stopped) return; // PARAR TUDO: nenhuma leitura de candle, de conta ou de mercado
      if (!this.control.disconnect && !this.accountReady) {
        try {
          await this.connectAccount(false); // religação que falhou antes: tenta de novo
        } catch (err) {
          this.events.emit(this.primarySymbol, "error", "warning", `Não consegui (re)ligar a conta: ${(err as Error).message}`);
        }
      }
      const now = Date.now();
      // As velas saem todas juntas no começo do ciclo: em fila, o último par esperaria todos os outros.
      for (const s of this.cfg.symbols) {
        for (const i of this.cfg.intervals) {
          const p = this.trading.klines(s, i, KLINES);
          p.catch(() => undefined); // o erro é tratado em processCombo
          this.prefetched.set(`${s}|${i}`, p);
        }
      }
      const offline = this.control.disconnect || !this.accountReady;
      const balance = offline ? 0 : await this.executor.balance();
      if (!offline && rollDayIfNeeded(this.risk, now, balance)) {
        this.events.emit(this.primarySymbol, "risk_halt", "info", "Novo dia (UTC): contadores diários zerados.");
      }
      if (now - this.eligibilityAt > ELIGIBILITY_REFRESH_MS) await this.refreshEligibility();
      await this.syncSettings();
      void this.syncSymbols();
      if (now - this.patternReportAt > PATTERN_REPORT_MS) this.publishPatternReport("Relatório periódico da memória de padrões.");
      void this.uploadPatternOccurrences();
      if (!offline) await this.reconcile();
      // Posição que o robô "reassumiu" depois da emergência também é fechada.
      if (!offline && this.control.halt === "emergency" && this.positions.size > 0) await this.flattenOwnPositions();
      const op = this.operation;
      if (!offline && op.closeAtEnd && !insideSchedule(op.schedule, now) && [...this.positions.values()].some((p) => p.strategyId !== "manual")) await this.flattenOwnPositions("fim_do_horario");

      for (const symbol of this.cfg.symbols) {
        for (const interval of this.cfg.intervals) {
          // Um par com erro (ex.: klines falhou) não pode impedir os outros
          // — principalmente o acompanhamento de posições abertas.
          try {
            await this.processCombo(symbol, interval, now);
          } catch (err) {
            this.events.emit(symbol, "error", "warning", `Erro em ${symbol} ${interval}: ${(err as Error).message}`);
          }
          try {
            await this.checkEarly(symbol, interval, now);
          } catch (err) {
            this.events.emit(symbol, "error", "warning", `Erro no pré-sinal ${symbol} ${interval}: ${(err as Error).message}`);
          }
        }
      }
      // Posição manual/do programador num tempo fora de BOT_INTERVALS (ex.: 5m): também é acompanhada (stop/alvo/tempo).
      for (const pos of [...this.positions.values()]) {
        if (this.cfg.intervals.includes(pos.interval)) continue;
        try {
          const candles = closedCandlesOnly(await this.trading.klines(pos.symbol, pos.interval, 120), this.trading.serverNow() - 1000);
          this.recentCandles.set(`${pos.symbol}|${pos.interval}`, candles.slice(-60));
          await this.managePosition(pos, candles, now);
        } catch (err) {
          this.events.emit(pos.symbol, "error", "warning", `Erro acompanhando ${pos.symbol} ${pos.interval}: ${(err as Error).message}`);
        }
      }
    } catch (err) {
      this.events.emit(this.primarySymbol, "error", "warning", `Erro no ciclo do bot: ${(err as Error).message}`);
    } finally {
      if (this.running) this.timer = setTimeout(() => void this.tick(), this.nextTickDelay());
    }
  }

  private async processCombo(symbol: string, interval: string, now: number): Promise<void> {
    const raw = await (this.prefetched.get(`${symbol}|${interval}`) ?? this.trading.klines(symbol, interval, KLINES));
    const candles: Candle[] = finalCandles(raw, this.trading.serverNow());
    if (candles.length === 0) return;

    // 1) Acompanha a posição deste símbolo, se ela pertence a este timeframe.
    this.recentCandles.set(`${symbol}|${interval}`, candles);
    const pos = this.positions.get(symbol);
    if (pos && pos.interval === interval) await this.managePosition(pos, candles, now);

    // 2) Candle novo fechado?
    const last = candles[candles.length - 1];
    const key = `${symbol}|${interval}`;
    if (this.lastCandle.get(key) === last.closeTime) return;
    this.lastCandle.set(key, last.closeTime);

    const fundingRate = await this.fundingRate(symbol);

    // Memória de padrões: aprende com TODO candle novo (mesmo velho), mas só sinaliza no recém-fechado.
    const bases = await this.feedPatternMemory(symbol, interval, candles);
    if (now - last.closeTime > MAX_SIGNAL_AGE_MS) return; // candle velho (ex.: logo após iniciar)
    await this.handlePatternBases(symbol, interval, bases, now);

    const enabled = new Set(this.activeStrategies().map((s) => s.id));
    for (const strategyId of this.cfg.strategies) {
      if (!enabled.has(strategyId)) continue; // desligada no aplicativo
      const strategy = strategyById(strategyId)!;
      const signal = strategy.detect(candles.slice(-strategy.lookback), { symbol, interval, fundingRate });
      if (!signal) continue;
      const isEligible = this.eligible.has(comboKey(symbol, interval, strategyId));
      this.events.emit(symbol, "signal", "info", `${signal.strategyName} ${signal.direction} em ${interval}.`, {
        signal,
        eligible: isEligible,
        aiPending: isEligible && this.aiStudies(symbol), // o painel e os avisos esperam a decisão das IAs
      });
      if (this.earlyTraded.has(`${symbol}|${interval}|${last.openTime}|${strategyId}`)) {
        this.events.emit(symbol, "entry_rejected", "info", "Sinal confirmado no fechamento: o robô já entrou nesta vela com ela em movimento.", { strategyId, interval });
        continue;
      }
      if (!isEligible) {
        this.events.emit(symbol, "entry_rejected", "info", "Sinal não operado: combinação não passou no backtest de elegibilidade.", {
          strategyId,
          interval,
        });
        continue;
      }
      await this.tryEnter(signal, now);
    }
  }

  private async feedPatternMemory(symbol: string, interval: string, tradingCandles: Candle[]): Promise<PendingBase[]> {
    if (!this.patterns.has(symbol, interval)) return [];
    const candles =
      this.trading === this.market
        ? tradingCandles
        : closedCandlesOnly(await this.market.klines(symbol, interval, 120), this.market.serverNow() - 1000);
    const res = this.patterns.append(symbol, interval, candles, this.fundingAt(symbol));
    if (res === "gap") {
      // Buraco na série (ex.: connector parado): recarrega do histórico real; nunca inventa candle.
      await this.loadPatternCombo(symbol, interval);
    }
    // Bases do último candle fechado — inclusive quando ele já veio no histórico carregado ao iniciar.
    const lastClose = tradingCandles[tradingCandles.length - 1]?.closeTime;
    return this.patterns.pending(symbol, interval).filter((b) => b.signalTime === lastClose);
  }

  private async handlePatternBases(symbol: string, interval: string, bases: PendingBase[], now: number): Promise<void> {
    const settings = this.settings;
    if (!settings.patternMemory.enabled || bases.length === 0) return;
    const decisions = this.patterns.decide(symbol, interval, bases, settings, now);
    if (decisions.length === 0) return;
    this.events.emit(symbol, "pattern_seen", "info", `${decisions.length} padrão(ões) no fechamento de ${interval}.`, {
      interval,
      profile: settings.patternMemory.activeProfile,
      patterns: decisions.map((d) => ({
        label: d.base.label,
        source: d.base.source,
        direction: d.base.direction,
        signature: d.signature,
        pass: d.gate.pass,
        reason: d.gate.reason,
        n: d.gate.n,
        winRatePct: d.gate.winRatePct,
        adjustedWinRatePct: d.gate.adjustedWinRatePct,
        wilsonLowerPct: d.gate.wilsonLowerPct,
        breakevenPct: d.gate.breakevenPct,
        expectancyR: d.gate.expectancyR,
      })),
    });

    for (const d of decisions.filter((x) => x.gate.pass)) {
      const signal = decisionToSignal(d);
      const comboEligible = !this.cfg.requireEligibility || this.patternEligible.has(comboKey(symbol, interval, PATTERN_STRATEGY_ID));
      const willTrade = settings.patternMemory.trade && this.cfg.patternTradingAllowed && comboEligible;
      this.events.emit(
        symbol,
        "pattern_signal",
        "info",
        `SINAL DE ${directionLabel(d.base.direction)}${comboEligible ? "" : " (NÃO VALIDADO)"} — ${d.base.label} em ${interval}: ${d.gate.winRatePct.toFixed(0)}% de acerto em ${d.gate.n} ocorrências (ajustado ${d.gate.adjustedWinRatePct.toFixed(0)}%).`,
        {
          signal,
          gate: d.gate,
          validated: comboEligible,
          profile: d.profile,
          willTrade,
          whyNotTrade: willTrade
            ? null
            : !settings.patternMemory.trade
              ? "Operação automática da memória desligada no aplicativo (só sinal)."
              : !this.cfg.patternTradingAllowed
                ? "PATTERN_TRADING_ALLOWED não está ligado no .env para este modo."
                : "Walk-forward da memória neste par ainda não foi aprovado.",
        }
      );
      if (willTrade) {
        await this.tryEnter(signal, now);
        break; // um sinal da memória por candle
      }
    }
  }

  /** Motivo para não abrir agora: controle do painel, valor/horário ou limite de risco. */
  private entryProblem(symbol: string, now: number): string | null {
    const problem = this.controlBlocksEntries() ?? this.operationBlocks(now);
    if (problem) return problem;
    const gate = canOpenPosition(this.risk, this.limits, symbol, now);
    return gate.ok ? null : gate.reason;
  }

  private aiStudies(symbol: string): boolean {
    return this.desk?.active === true && !this.positions.has(symbol);
  }

  /**
   * Sinal das regras: com IA configurada, ela estuda o gráfico e precisa aprovar antes de o robô entrar. Estuda mesmo com o
   * robô impedido (valor 0, pausa, limite do dia): o sinal na tela serve para quem entra à mão na Binance.
   */
  private async tryEnter(signal: StrategySignal, now: number): Promise<void> {
    const symbol = signal.symbol;
    const problem = this.entryProblem(symbol, now);
    if (problem) {
      this.events.emit(symbol, "entry_rejected", "info", problem, { strategyId: signal.strategyId });
    }
    if (!this.aiStudies(symbol)) return problem ? undefined : this.enter(signal, now);
    // Fora do ciclo: a IA leva segundos, e o acompanhamento das posições e o botão de emergência não podem esperar por ela.
    const p = (this.reviews.get(symbol) ?? Promise.resolve())
      .then(() => this.reviewAndEnter(signal, this.desk!, problem !== null))
      .catch((err: Error) => void this.events.emit(symbol, "error", "warning", `Análise das IAs em ${symbol} falhou, o robô não entrou: ${err.message}`))
      .finally(() => {
        if (this.reviews.get(symbol) === p) this.reviews.delete(symbol);
      });
    this.reviews.set(symbol, p);
  }

  private async reviewAndEnter(signal: StrategySignal, desk: AiDesk, blocked: boolean): Promise<void> {
    const { symbol, interval } = signal;
    if (!this.running || this.positions.has(symbol)) return; // outro sinal da fila já entrou
    const candles = this.recentCandles.get(`${symbol}|${interval}`) ?? [];
    const { approved, doubt, opinions, errors } = await desk.review(this.market, signal, candles, await this.fundingRate(symbol), { claudeMaxUsd: this.operation.claudeMaxUsd });
    const want = signal.direction === "LONG" ? "COMPRA" : "VENDA";
    const what = `${want} em ${symbol} (${interval}): ${signal.strategyName}`;
    const tie = !doubt ? "" : opinions.some((o) => o.ai === "Claude") ? " (houve dúvida, a Claude desempatou)" : " (dúvida sem desempate)";
    this.events.emit(
      symbol,
      "ai_read",
      approved === null ? "warning" : "info",
      approved ? `IAs aprovaram ${what}${tie}.` : approved === false ? `IAs recusaram ${what}${tie}.` : `Robô não entrou: nenhuma IA respondeu sobre ${what}${errors.length ? ` — ${errors.join(" · ")}` : ""}.`,
      {
        robot: true,
        approved,
        entry: signal,
        willTrade: !blocked,
        opinions,
        errors,
        // Só a recusa vai para o catálogo (mede se recusar ajudou); a aprovada é medida pela própria operação.
        ...(approved === false ? { signal: { ...signal, setupName: signal.strategyName, strategyName: "IA recusou" } } : {}),
      }
    );
    if (!approved || blocked) return;
    while (this.controlBusy) await new Promise((r) => setTimeout(r, 20));
    this.controlBusy = true;
    try {
      if (this.tickInFlight) await this.tickInFlight.catch(() => undefined);
      if (!this.running) return;
      const problem = this.entryProblem(symbol, Date.now()); // pode ter mudado enquanto as IAs pensavam
      if (problem) {
        this.events.emit(symbol, "entry_rejected", "info", problem, { strategyId: signal.strategyId });
        return;
      }
      this.tickInFlight = this.enter(signal, Date.now(), true); // stop() e a emergência esperam a ordem terminar
      await this.tickInFlight;
    } finally {
      this.controlBusy = false;
    }
  }

  private async enter(signal: StrategySignal, now: number, reviewed = false): Promise<void> {
    const symbol = signal.symbol;
    // Tempo entre a vela fechar na Binance e o robô decidir (o robô só vê a vela depois que ela fecha).
    if (!reviewed) latency.add("signal", this.trading.serverNow() - signal.candleCloseTime); // com IA, mediria a IA e não o robô
    const rules = this.rules.get(symbol)!;
    const [balance, ref] = await Promise.all([this.executor.balance(), this.executor.referencePrice(symbol)]);
    // Comparação de preço: o sinal foi calculado num preço; se o mercado já andou muito desde então, entrar agora é outra operação.
    const chase = chaseProblem(signal.direction, signal.entryReference, signal.stopLoss, ref);
    if (chase) {
      this.events.emit(symbol, "entry_rejected", "info", chase, { strategyId: signal.strategyId, ref, entryReference: signal.entryReference });
      return;
    }
    const costs = await this.measuredCosts(symbol, signal.interval, ref);
    const planned = planOrder({
      direction: signal.direction,
      entryPrice: ref,
      stopLoss: signal.stopLoss,
      takeProfit: signal.takeProfit,
      balance,
      rules,
      riskPerTradePct: Math.min(this.cfg.riskPerTradePct, RISK_PROFILES[this.operation.profile].riskPerTradePct),
      maxLeverage: this.cfg.maxLeverage,
      // Valor por operação do painel é TETO: o tamanho por risco do .env continua valendo se for menor.
      maxPositionNotionalUsdt: Math.min(this.cfg.maxPositionNotionalUsdt > 0 ? this.cfg.maxPositionNotionalUsdt : Infinity, this.operation.tradeValueUsd),
      riskDistance: DEFAULT_BACKTEST_CONFIG.riskDistance,
      costPct: costs.totalPct + 0.05, // + slippage extra de stop, como no backtest
    });
    if (!planned.ok) {
      this.events.emit(symbol, "entry_rejected", "info", planned.reason, { strategyId: signal.strategyId });
      return;
    }
    const comp = this.compensate(planned.plan, signal.direction, ref, rules, costs);
    if (!comp.ok) {
      this.events.emit(symbol, "entry_rejected", "info", `Sem lucro depois dos atrasos: ${comp.reason}`, { strategyId: signal.strategyId, costs });
      return;
    }
    const plan = comp.plan;

    if (this.preparedLeverage.get(symbol) !== plan.leverage) {
      await this.executor.prepareSymbol(symbol, plan.leverage);
      this.preparedLeverage.set(symbol, plan.leverage);
    }

    const outcome = await this.executor.open(signal, plan, rules);
    if (!outcome.ok) {
      this.events.emit(symbol, outcome.severity === "critical" ? "protection_failed" : "entry_rejected", outcome.severity, outcome.reason, {
        strategyId: signal.strategyId,
        plan,
      });
      if (outcome.ticket) {
        // A entrada PODE ter executado: conta como operação do dia e vigia até ter certeza.
        this.risk.tradesToday += 1;
        this.addGuard(outcome.ticket, `entrada às ${new Date().toISOString()} sem confirmação completa: ${outcome.reason}`);
      }
      return;
    }

    this.recordSlippage(signal.direction, ref, outcome.position.entryPrice);
    registerOpen(this.risk, symbol);
    this.positions.set(symbol, outcome.position);
    this.events.emit(symbol, "position_opened", "info", `${signal.direction} aberto com stop na exchange.${comp.early ? " Alvo antecipado pelos atrasos medidos." : ""}`, {
      position: outcome.position,
      plan,
      reasons: signal.reasons,
      costs: { ...costs, ref },
    });
    for (const w of outcome.warnings) this.events.emit(symbol, "protection_failed", "warning", w);
    if (outcome.exitNow) {
      const closed = await this.executor.closeAtMarket(outcome.position, rules, outcome.exitNow);
      this.finishClose(outcome.position, closed, now);
    }
  }

  private async managePosition(pos: ManagedPosition, candles: Candle[], now: number): Promise<void> {
    const sinceOpen = candles.filter((c) => c.closeTime > pos.openedAt);
    const outcome = await this.executor.check(pos, sinceOpen);
    this.finishClose(pos, outcome, now); // registra fechamento ou emite alerta

    // Mesmo tempo máximo do backtest — o bot não pode operar diferente do que foi medido.
    const maxHoldMs = DEFAULT_BACKTEST_CONFIG.maxHoldCandles * INTERVAL_MS[pos.interval];
    if (!outcome.closed && now - pos.openedAt > maxHoldMs) {
      this.finishClose(pos, await this.executor.closeAtMarket(pos, this.rules.get(pos.symbol)!, "tempo_maximo"), now);
    }
  }

  private finishClose(pos: ManagedPosition, outcome: CheckOutcome, now: number): void {
    if (!outcome.closed) {
      if (outcome.alert) {
        this.events.emit(pos.symbol, "protection_failed", outcome.alert.severity, outcome.alert.message);
        if (outcome.alert.severity === "critical") this.risk.blockedSymbols.set(pos.symbol, outcome.alert.message);
      }
      return;
    }
    // Comparação do preço de saída com o gatilho (stop/alvo): quanto escorregou de verdade.
    let exitSlippagePct: number | null = null;
    if (outcome.exitPrice && (outcome.exitReason === "stop" || outcome.exitReason === "target")) {
      const trigger = Number(outcome.exitReason === "stop" ? pos.stopTrigger : pos.targetTrigger);
      if (trigger > 0) {
        exitSlippagePct = ((trigger - outcome.exitPrice) / trigger) * 100 * (pos.direction === "LONG" ? 1 : -1);
        latency.add("exit", exitSlippagePct);
      }
    }
    this.positions.delete(pos.symbol);
    this.clearScheduledExit(pos.symbol);
    this.risk.blockedSymbols.delete(pos.symbol); // alerta crítico anterior desta posição deixa de valer
    registerClose(this.risk, pos.symbol, outcome.resultUsd, now);
    const estimatedNote = outcome.estimated ? " (ESTIMADO de forma conservadora — a Binance ainda não publicou o valor real)" : "";
    this.events.emit(
      pos.symbol,
      "position_closed",
      outcome.resultUsd >= 0 ? "info" : "warning",
      `Posição encerrada (${outcome.exitReason}): resultado ${outcome.resultUsd.toFixed(2)} ${this.cfg.quoteAsset}${estimatedNote}.`,
      {
        strategyId: pos.strategyId,
        interval: pos.interval,
        resultUsd: outcome.resultUsd,
        resultR: pos.riskUsd > 0 ? outcome.resultUsd / pos.riskUsd : null,
        exitReason: outcome.exitReason,
        exitPrice: outcome.exitPrice ?? null,
        exitSlippagePct,
        entryPrice: pos.entryPrice,
        direction: pos.direction,
        openedAt: pos.openedAt,
        estimated: Boolean(outcome.estimated),
      }
    );
  }
}
