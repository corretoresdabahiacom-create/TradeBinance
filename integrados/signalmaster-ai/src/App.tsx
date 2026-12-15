import React, { useState, useEffect, useCallback } from 'react';
import { 
  CurrencyPair, 
  Candle, 
  Signal, 
  TimeFrame, 
  UserAuth, 
  HistoricalStat,
  NotificationSettings
} from './types/signal';
import { 
  SPOT_PAIRS, 
  fetchBinanceKlines,
  catalogSignalForPair, 
  catalogSpotSignals,
  getInitialHistoricalStats,
  mapTimeframeToBinanceInterval
} from './utils/marketData';
import { playCallAudioAlert } from './utils/audioAlert';
import { Navbar } from './components/Navbar';
import { LoginModal } from './components/LoginModal';
import { TermsModal } from './components/TermsModal';
import { ForgotPasswordModal } from './components/ForgotPasswordModal';
import { PlansModal } from './components/PlansModal';
import { CandleChart } from './components/CandleChart';
import { SignalCataloger } from './components/SignalCataloger';
import { AssertivenessHistory } from './components/AssertivenessHistory';
import { PushNotificationManager } from './components/PushNotificationManager';
import { BacktestModal } from './components/BacktestModal';
import { IaRiskManager } from './components/IaRiskManager';
import { PairHeatmap } from './components/PairHeatmap';
import { NotificationSettingsModal } from './components/NotificationSettingsModal';
import { 
  Sparkles, 
  Activity, 
  Bot,
  Zap,
  Radio,
  AlertTriangle,
  ShieldAlert
} from 'lucide-react';

export default function App() {
  // Navigation State
  const [activeTab, setActiveTab] = useState<'dashboard' | 'cataloger' | 'risk-manager' | 'history'>('dashboard');

  // Auth & Plan State
  const [user, setUser] = useState<UserAuth>({
    isLoggedIn: false,
    email: '',
    name: 'Trader',
    plan: {
      name: 'Pro',
      minScoreFilter: 50,
      allowedTimeframes: ['15m', '30m', '1h'],
      aiEnginesCount: 5,
      pushNotificationsEnabled: true,
      soundAlertsEnabled: true,
    },
  });

  // Modal Visibility States
  const [isLoginOpen, setIsLoginOpen] = useState(false);
  const [isTermsOpen, setIsTermsOpen] = useState(false);
  const [isForgotOpen, setIsForgotOpen] = useState(false);
  const [isPlansOpen, setIsPlansOpen] = useState(false);
  const [isNotifSettingsOpen, setIsNotifSettingsOpen] = useState(false);

  // Backtest Modal State
  const [isBacktestOpen, setIsBacktestOpen] = useState(false);
  const [selectedBacktestSignal, setSelectedBacktestSignal] = useState<Signal | null>(null);

  const handleOpenBacktest = (sig: Signal) => {
    setSelectedBacktestSignal(sig);
    setIsBacktestOpen(true);
  };

  // Settings & Filter States
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [pushEnabled, setPushEnabled] = useState(true);
  const [selectedTimeframe, setSelectedTimeframe] = useState<TimeFrame>('15m');
  const [minScoreFilter, setMinScoreFilter] = useState<number>(50);

  // Configurable Push Notification Settings
  const [notificationSettings, setNotificationSettings] = useState<NotificationSettings>(() => {
    const saved = localStorage.getItem('spot_notif_settings');
    if (saved) {
      try { return JSON.parse(saved); } catch (e) { console.error(e); }
    }
    return {
      minConfluenceScore: 80,
      allowedPairs: ['BTC/USDT', 'ETH/USDT', 'SOL/USDT', 'BNB/USDT', 'XRP/USDT'],
    };
  });

  // Risk Manager Rules State (Circuit Breaker & Stop Loss)
  const [riskState, setRiskState] = useState(() => {
    const saved = localStorage.getItem('spot_risk_state');
    if (saved) {
      try { return JSON.parse(saved); } catch (e) { console.error(e); }
    }
    return {
      consecutiveLosses: 0,
      dailyLossPercent: 0,
      dailyGainPercent: 0,
      isCircuitBreakerActive: false,
      isDailyStopActive: false,
    };
  });

  // Binance Spot Pairs State
  const [pairs, setPairs] = useState<CurrencyPair[]>(SPOT_PAIRS);
  const [selectedPairIds, setSelectedPairIds] = useState<[string, string, string]>([
    'btc_usdt',
    'eth_usdt',
    'sol_usdt',
  ]);

  // Candle History Map for each pair
  const [candleMap, setCandleMap] = useState<Record<string, Candle[]>>({});

  // Active Signals & Cataloged Signals
  const [signals, setSignals] = useState<Signal[]>(() => {
    const saved = localStorage.getItem('spot_signals_catalog');
    if (saved) {
      try { return JSON.parse(saved); } catch (e) { console.error(e); }
    }
    return [];
  });
  const [activeNotificationSignal, setActiveNotificationSignal] = useState<Signal | null>(null);
  const [isCataloging, setIsCataloging] = useState(false);
  const [wsConnected, setWsConnected] = useState<boolean>(false);

  // Sync state to localStorage for page reloads / app restarts
  useEffect(() => {
    localStorage.setItem('spot_signals_catalog', JSON.stringify(signals));
  }, [signals]);

  useEffect(() => {
    localStorage.setItem('spot_risk_state', JSON.stringify(riskState));
  }, [riskState]);

  useEffect(() => {
    localStorage.setItem('spot_notif_settings', JSON.stringify(notificationSettings));
  }, [notificationSettings]);

  // Historical Win/Loss Stats
  const [historicalStats] = useState<HistoricalStat[]>(getInitialHistoricalStats());

  // Signal Note Update Handler (Journal de Operações)
  const handleUpdateSignalNote = (signalId: string, note: string) => {
    setSignals((prev) => prev.map((s) => (s.id === signalId ? { ...s, userNotes: note } : s)));
  };

  // Initialize Real Binance Candle History for all pairs
  const loadPairCandles = useCallback(async () => {
    const updatedMap: Record<string, Candle[]> = {};
    for (const pair of pairs) {
      const klines = await fetchBinanceKlines(pair.binanceSymbol, selectedTimeframe, 80);
      updatedMap[pair.id] = klines;
      if (klines.length > 0) {
        const lastClose = klines[klines.length - 1].close;
        setPairs(prevPairs => prevPairs.map(p => p.id === pair.id ? { ...p, currentPrice: lastClose } : p));
      }
    }
    setCandleMap(updatedMap);
  }, [pairs, selectedTimeframe]);

  useEffect(() => {
    loadPairCandles();
  }, [selectedTimeframe]);

  // Generate / Catalog Binance Spot Signals
  const runSignalCataloger = useCallback(async () => {
    if (riskState.isCircuitBreakerActive || riskState.isDailyStopActive) {
      console.warn("Signal cataloging blocked by Risk Manager rules.");
      return;
    }
    setIsCataloging(true);
    const cataloged = await catalogSpotSignals(pairs, selectedTimeframe);
    const filtered = cataloged.filter(s => s.confluenceScore >= minScoreFilter);

    if (filtered.length > 0) {
      setSignals(filtered);
      const topSignal = filtered[0];
      if (topSignal) {
        setActiveNotificationSignal(topSignal);
        if (soundEnabled) playCallAudioAlert();
      }
    }
    setIsCataloging(false);
  }, [pairs, selectedTimeframe, minScoreFilter, soundEnabled, riskState]);

  // Initial catalog run
  useEffect(() => {
    if (Object.keys(candleMap).length > 0 && signals.length === 0) {
      runSignalCataloger();
    }
  }, [candleMap, signals.length, runSignalCataloger]);

  // Real-Time Binance WebSocket Stream with Auto-Reconnect & REST Polling Fallback
  useEffect(() => {
    const intervalStr = mapTimeframeToBinanceInterval(selectedTimeframe);
    const streams = SPOT_PAIRS.map(p => `${p.binanceSymbol.toLowerCase()}@kline_${intervalStr}`).join('/');
    const wsUrl = `wss://stream.binance.com:9443/stream?streams=${streams}`;

    let ws: WebSocket | null = null;
    let reconnectTimeoutId: NodeJS.Timeout | null = null;
    let isComponentMounted = true;

    function evaluateSignalTrigger(symbol: string, high: number, low: number, close: number) {
      // 1. Update current pair price in state
      const targetPair = SPOT_PAIRS.find(p => p.binanceSymbol === symbol);
      if (targetPair) {
        setPairs(prev => prev.map(p => p.binanceSymbol === symbol ? { ...p, currentPrice: close } : p));
        
        // Update candle map's last candle
        setCandleMap(prev => {
          const list = prev[targetPair.id];
          if (!list || list.length === 0) return prev;
          const last = list[list.length - 1];
          const updatedLast: Candle = {
            ...last,
            close,
            high: Math.max(last.high, high),
            low: Math.min(last.low, low),
          };
          return { ...prev, [targetPair.id]: [...list.slice(0, -1), updatedLast] };
        });
      }

      // 2. Real-time automated monitoring of active signals for TP or SL hit
      setSignals(prevSignals => {
        let changed = false;
        const updated = prevSignals.map(sig => {
          if (sig.binanceSymbol !== symbol) return sig;
          if (sig.status === 'TP Atingido' || sig.status === 'SL Atingido') return sig;

          let newStatus = sig.status;
          let exitPrice = sig.exitPrice;
          let resultR = sig.resultR;

          // Check TP hit condition
          if (high >= sig.takeProfit) {
            newStatus = 'TP Atingido';
            exitPrice = sig.takeProfit;
            resultR = Number(((sig.takeProfit - sig.entryPrice) / (sig.entryPrice - sig.stopLoss)).toFixed(2));
            changed = true;
          } else if (low <= sig.stopLoss) {
            // Check SL hit condition
            newStatus = 'SL Atingido';
            exitPrice = sig.stopLoss;
            resultR = -1.0;
            changed = true;
          } else {
            newStatus = 'Em Andamento';
            changed = true;
          }

          return {
            ...sig,
            status: newStatus,
            exitPrice,
            resultR
          };
        });

        return changed ? updated : prevSignals;
      });
    }

    function connectWs() {
      if (!isComponentMounted) return;

      try {
        ws = new WebSocket(wsUrl);

        ws.onopen = () => {
          if (!isComponentMounted) return;
          setWsConnected(true);
        };

        ws.onmessage = (event) => {
          if (!isComponentMounted) return;
          try {
            const message = JSON.parse(event.data);
            if (!message.data || !message.data.k) return;

            const k = message.data.k;
            const symbol = k.s; // e.g. "BTCUSDT"
            const high = parseFloat(k.h);
            const low = parseFloat(k.l);
            const close = parseFloat(k.c);

            evaluateSignalTrigger(symbol, high, low, close);
          } catch (err) {
            console.error("WS message parse error:", err);
          }
        };

        ws.onerror = () => {
          if (!isComponentMounted) return;
          setWsConnected(false);
        };

        ws.onclose = () => {
          if (!isComponentMounted) return;
          setWsConnected(false);
          // Auto reconnect after 3 seconds
          reconnectTimeoutId = setTimeout(() => {
            if (isComponentMounted) connectWs();
          }, 3000);
        };
      } catch (e) {
        console.warn("WebSocket init error:", e);
        setWsConnected(false);
        reconnectTimeoutId = setTimeout(() => {
          if (isComponentMounted) connectWs();
        }, 5000);
      }
    }

    connectWs();

    // REST Polling Fallback Interval (Every 10 seconds):
    // Fetches live klines from Binance API to ensure signals never get stuck even if WS drops
    const restPollingInterval = setInterval(async () => {
      if (!isComponentMounted) return;

      for (const pair of SPOT_PAIRS) {
        const urls = [
          `https://api.binance.com/api/v3/ticker/24hr?symbol=${pair.binanceSymbol}`,
          `https://data-api.binance.vision/api/v3/ticker/24hr?symbol=${pair.binanceSymbol}`,
        ];

        for (const url of urls) {
          try {
            const res = await fetch(url);
            if (res.ok) {
              const data = await res.json();
              const close = parseFloat(data.lastPrice);
              const high = parseFloat(data.highPrice);
              const low = parseFloat(data.lowPrice);
              evaluateSignalTrigger(pair.binanceSymbol, high, low, close);
              break;
            }
          } catch {
            // try next url
          }
        }
      }
    }, 10000);

    return () => {
      isComponentMounted = false;
      if (ws) ws.close();
      if (reconnectTimeoutId) clearTimeout(reconnectTimeoutId);
      clearInterval(restPollingInterval);
    };
  }, [selectedTimeframe]);

  // Handlers for Pair Swap in 3-Grid Dashboard
  const handlePairChange = (index: 0 | 1 | 2, newPairId: string) => {
    setSelectedPairIds((prev) => {
      const updated = [...prev] as [string, string, string];
      updated[index] = newPairId;
      return updated;
    });
  };

  // Auth Handlers
  const handleLoginSuccess = (email: string, name: string) => {
    setUser((prev) => ({
      ...prev,
      isLoggedIn: true,
      email,
      name,
    }));
  };

  const handleLogout = () => {
    setUser((prev) => ({
      ...prev,
      isLoggedIn: false,
      email: '',
      name: 'Trader',
    }));
  };

  const handleSelectPlan = (planName: 'Free' | 'Pro' | 'VIP AI') => {
    setUser((prev) => ({
      ...prev,
      plan: {
        ...prev.plan,
        name: planName,
      },
    }));
  };  // Active Pair Objects for the 3 Charts
  const pair1 = pairs.find((p) => p.id === selectedPairIds[0]) || pairs[0];
  const pair2 = pairs.find((p) => p.id === selectedPairIds[1]) || pairs[1];
  const pair3 = pairs.find((p) => p.id === selectedPairIds[2]) || pairs[2];

  const signal1 = signals.find((s) => s.pair === pair1.symbol);
  const signal2 = signals.find((s) => s.pair === pair2.symbol);
  const signal3 = signals.find((s) => s.pair === pair3.symbol);

  // Active signals in correlated pairs detection
  const activeSignalsList = signals.filter(s => s.status === 'Em Andamento' || s.status === 'Aguardando');
  const activeCorrelatedPairs = Array.from(new Set(activeSignalsList.map(s => s.pair)));

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 font-sans antialiased flex flex-col justify-between selection:bg-amber-400 selection:text-slate-950 overflow-x-hidden">
      
      {/* Header Navigation */}
      <Navbar
        user={user}
        onOpenLogin={() => setIsLoginOpen(true)}
        onOpenPlans={() => setIsPlansOpen(true)}
        onLogout={handleLogout}
        soundEnabled={soundEnabled}
        onToggleSound={() => setSoundEnabled(!soundEnabled)}
        pushEnabled={pushEnabled}
        onTogglePush={() => {
          if (!pushEnabled && 'Notification' in window) {
            Notification.requestPermission();
          }
          setPushEnabled(!pushEnabled);
        }}
        onOpenNotificationSettings={() => setIsNotifSettingsOpen(true)}
        activeTab={activeTab}
        onTabChange={setActiveTab}
      />

      {/* Main Content Area */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-2 sm:px-4 lg:px-8 py-4 sm:py-6 space-y-4 sm:space-y-6">
        
        {/* Top Control Bar: Timeframe & Confluence Score Bar */}
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-3 sm:p-4 shadow-xl flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 sm:gap-4 overflow-hidden">
          
          <div className="flex items-center gap-3 shrink-0">
            <div className="w-9 h-9 rounded-xl bg-amber-500/10 border border-amber-500/30 flex items-center justify-center text-white shrink-0">
              <Bot className="w-5 h-5 text-amber-400" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="font-extrabold text-xs sm:text-base text-white">Análise Confluência Binance Spot</h1>
                <span className="text-[10px] bg-amber-500/10 text-amber-400 border border-amber-500/30 px-2 py-0.5 rounded-full font-bold flex items-center gap-1 font-mono">
                  <Radio className={`w-3 h-3 ${wsConnected ? 'text-emerald-400 animate-pulse' : 'text-slate-500'}`} />
                  {wsConnected ? 'WS Conectado' : 'Conectando WebSocket...'}
                </span>
              </div>
              <p className="text-[11px] text-slate-400">
                Ponderação Spot: Tendência EMA (35%), Momentum MACD (30%), RSI (20%), Bollinger (15%)
              </p>
            </div>
          </div>

          {/* Controls: Timeframe Selector & Score Filter & Scan Button */}
          <div className="flex items-center gap-2 sm:gap-3 w-full sm:w-auto overflow-x-auto no-scrollbar whitespace-nowrap py-1">
            
            {/* Timeframe Buttons (15m, 30m, 1h) */}
            <div className="flex bg-slate-850 p-1 rounded-xl border border-slate-800 shrink-0">
              {(['15m', '30m', '1h'] as TimeFrame[]).map((tf) => (
                <button
                  key={tf}
                  id={`btn-tf-${tf}`}
                  onClick={() => setSelectedTimeframe(tf)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                    selectedTimeframe === tf 
                      ? 'bg-amber-400 text-slate-950 shadow-md shadow-amber-500/20' 
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {mapTimeframeToBinanceInterval(tf)}
                </button>
              ))}
            </div>

            {/* Min Score Dropdown */}
            <select
              id="select-score-filter"
              value={minScoreFilter}
              onChange={(e) => setMinScoreFilter(Number(e.target.value))}
              className="bg-slate-850 border border-slate-700 text-white font-extrabold text-xs rounded-xl px-3 py-2 focus:outline-none focus:border-amber-500 cursor-pointer shrink-0"
            >
              <option value={50}>Todos os Sinais (Score ≥ 50)</option>
              <option value={70}>Score ≥ 70 (Confluência Moderada)</option>
              <option value={80}>Score ≥ 80 (Alta Confluência)</option>
            </select>

            {/* Manual Scan Trigger Button */}
            <button
              id="btn-manual-scan"
              onClick={runSignalCataloger}
              disabled={isCataloging || riskState.isCircuitBreakerActive || riskState.isDailyStopActive}
              className="bg-amber-400 hover:bg-amber-300 text-slate-950 font-black px-3 py-2 rounded-xl text-xs shadow-md shadow-amber-500/20 transition-all flex items-center gap-1.5 shrink-0 disabled:opacity-50 cursor-pointer"
            >
              <Sparkles className={`w-3.5 h-3.5 fill-slate-950 ${isCataloging ? 'animate-spin' : ''}`} />
              <span>{isCataloging ? 'Buscando...' : 'Buscar Sinais Binance'}</span>
            </button>

          </div>

        </div>

        {/* TAB 1: DASHBOARD */}
        {activeTab === 'dashboard' && (
          <div className="space-y-6">
            
            {/* Risk Manager Circuit Breaker / Stop Loss Warning */}
            {(riskState.isCircuitBreakerActive || riskState.isDailyStopActive) && (
              <div className="bg-rose-500/15 border-2 border-rose-500/50 p-4 rounded-2xl text-rose-300 flex items-center gap-3 shadow-xl">
                <ShieldAlert className="w-6 h-6 text-rose-400 shrink-0" />
                <div className="text-xs">
                  <h4 className="font-extrabold text-sm text-white">🛑 SINAIS BLOQUEADOS PELO IA RISK MANAGER</h4>
                  <p className="text-rose-200/90 mt-0.5">
                    A geração de novos sinais de entrada está pausada para proteção estrita do seu capital. Limite de Stop Diário ou Circuit Breaker atingido. Você pode gerenciar ou resetar as regras na aba "IA Risk Manager".
                  </p>
                </div>
              </div>
            )}

            {/* Pair Correlation Warning Banner */}
            {activeCorrelatedPairs.length >= 2 && (
              <div className="bg-amber-500/10 border border-amber-500/40 p-4 rounded-2xl flex items-start gap-3 text-amber-300 shadow-xl">
                <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
                <div>
                  <h4 className="font-extrabold text-sm text-amber-300">Aviso de Correlação de Pares Ativos</h4>
                  <p className="text-xs text-amber-200/90 mt-0.5 leading-relaxed">
                    Foram detectados sinais ativos simultâneos em pares historicamente correlacionados ({activeCorrelatedPairs.join(', ')}). Estes pares tendem a se mover juntos no mercado spot — operações simultâneas aumentam a exposição ao mesmo risco sistêmico de mercado, sem gerar diversificação real.
                  </p>
                </div>
              </div>
            )}

            <div className="flex items-center justify-between">
              <h2 className="text-lg font-extrabold text-white flex items-center gap-2">
                <Activity className="w-5 h-5 text-amber-400" />
                <span>Gráficos Binance Spot ({mapTimeframeToBinanceInterval(selectedTimeframe)})</span>
              </h2>

              <button
                onClick={runSignalCataloger}
                disabled={isCataloging || riskState.isCircuitBreakerActive || riskState.isDailyStopActive}
                className="text-xs text-white hover:text-amber-300 font-bold flex items-center gap-1 bg-amber-500/10 border border-amber-500/30 px-3 py-1.5 rounded-xl transition-all cursor-pointer disabled:opacity-50"
              >
                <Zap className="w-3.5 h-3.5 fill-amber-400 text-amber-400" />
                <span>{isCataloging ? 'Atualizando...' : 'Recalcular Confluências'}</span>
              </button>
            </div>

            {/* 3-Pair Responsive Candlestick Grid */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
              
              {/* Chart Pair 1 */}
              <CandleChart
                pair={pair1}
                timeframe={selectedTimeframe}
                candles={candleMap[pair1.id] || []}
                signal={signal1}
                onPairChange={(id) => handlePairChange(0, id)}
                allPairs={pairs}
                onOpenBacktest={handleOpenBacktest}
              />

              {/* Chart Pair 2 */}
              <CandleChart
                pair={pair2}
                timeframe={selectedTimeframe}
                candles={candleMap[pair2.id] || []}
                signal={signal2}
                onPairChange={(id) => handlePairChange(1, id)}
                allPairs={pairs}
                onOpenBacktest={handleOpenBacktest}
              />

              {/* Chart Pair 3 */}
              <CandleChart
                pair={pair3}
                timeframe={selectedTimeframe}
                candles={candleMap[pair3.id] || []}
                signal={signal3}
                onPairChange={(id) => handlePairChange(2, id)}
                allPairs={pairs}
                onOpenBacktest={handleOpenBacktest}
              />

            </div>

            {/* Pair Volatility & Heatmap */}
            <div className="mt-8">
              <PairHeatmap
                signals={signals}
                pairs={pairs}
                onSelectPairTimeframe={(pairSymbol, tf) => {
                  setSelectedTimeframe(tf);
                  const matchingPair = pairs.find((p) => p.symbol === pairSymbol);
                  if (matchingPair) {
                    handlePairChange(0, matchingPair.id);
                  }
                }}
              />
            </div>

            {/* Integrated Signal Cataloger Preview on Dashboard */}
            <div className="mt-8">
              <SignalCataloger
                signals={signals}
                minScoreFilter={minScoreFilter}
                onMinScoreChange={setMinScoreFilter}
                selectedTimeframe={selectedTimeframe}
                onTimeframeChange={setSelectedTimeframe}
                onGenerateCatalog={runSignalCataloger}
                isGenerating={isCataloging}
                onUpdateSignalNote={handleUpdateSignalNote}
              />
            </div>

          </div>
        )}

        {/* TAB 2: HISTÓRICO DE SINAIS FULL PAGE */}
        {activeTab === 'cataloger' && (
          <SignalCataloger
            signals={signals}
            minScoreFilter={minScoreFilter}
            onMinScoreChange={setMinScoreFilter}
            selectedTimeframe={selectedTimeframe}
            onTimeframeChange={setSelectedTimeframe}
            onGenerateCatalog={runSignalCataloger}
            isGenerating={isCataloging}
            onUpdateSignalNote={handleUpdateSignalNote}
          />
        )}

        {/* TAB 3: IA RISK MANAGER FULL PAGE */}
        {activeTab === 'risk-manager' && (
          <IaRiskManager
            signals={signals}
            onOpenBacktest={handleOpenBacktest}
            riskState={riskState}
            onUpdateRiskState={setRiskState}
          />
        )}

        {/* TAB 4: HISTÓRICO DE ASSERTIVIDADE FULL PAGE */}
        {activeTab === 'history' && (
          <AssertivenessHistory stats={historicalStats} />
        )}

      </main>

      {/* Footer Disclaimer */}
      <footer className="bg-slate-900 border-t border-slate-800 text-slate-400 text-xs py-6 mt-12">
        <div className="max-w-7xl mx-auto px-4 text-center space-y-2">
          <div className="flex items-center justify-center gap-3 text-slate-300 font-bold">
            <button onClick={() => setIsTermsOpen(true)} className="hover:text-amber-400 transition-colors cursor-pointer">
              Termos e Condições
            </button>
            <span>•</span>
            <button onClick={() => setIsPlansOpen(true)} className="hover:text-amber-400 transition-colors cursor-pointer">
              Assinar Plano
            </button>
            <span>•</span>
            <button onClick={() => setIsLoginOpen(true)} className="hover:text-amber-400 transition-colors cursor-pointer">
              Área de Membros
            </button>
          </div>
          <p className="text-[11px] text-slate-500 max-w-3xl mx-auto">
            Binance Spot IA é uma plataforma de análise técnica automatizada por Score de Confluência baseada exclusivamente em dados reais de mercado e Klines Binance API. Negociações no mercado cripto spot envolvem risco de capital.
          </p>
        </div>
      </footer>

      {/* Modals */}
      <LoginModal
        isOpen={isLoginOpen}
        onClose={() => setIsLoginOpen(false)}
        onLoginSuccess={handleLoginSuccess}
        onOpenTerms={() => { setIsLoginOpen(false); setIsTermsOpen(true); }}
        onOpenForgotPassword={() => { setIsLoginOpen(false); setIsForgotOpen(true); }}
        onOpenPlans={() => { setIsLoginOpen(false); setIsPlansOpen(true); }}
      />

      <TermsModal
        isOpen={isTermsOpen}
        onClose={() => setIsTermsOpen(false)}
      />

      <ForgotPasswordModal
        isOpen={isForgotOpen}
        onClose={() => setIsForgotOpen(false)}
      />

      <PlansModal
        isOpen={isPlansOpen}
        onClose={() => setIsPlansOpen(false)}
        currentPlan={user.plan}
        onSelectPlan={handleSelectPlan}
      />

      <NotificationSettingsModal
        isOpen={isNotifSettingsOpen}
        onClose={() => setIsNotifSettingsOpen(false)}
        settings={notificationSettings}
        onSaveSettings={setNotificationSettings}
      />

      {/* Backtest Modal */}
      <BacktestModal
        isOpen={isBacktestOpen}
        onClose={() => setIsBacktestOpen(false)}
        signal={selectedBacktestSignal}
      />

      {/* Push & Toast Notifications Overlay */}
      <PushNotificationManager
        activeSignal={activeNotificationSignal}
        pushEnabled={pushEnabled}
        minNotificationScore={notificationSettings.minConfluenceScore}
        allowedPairs={notificationSettings.allowedPairs}
        onDismiss={() => setActiveNotificationSignal(null)}
      />

    </div>
  );
}
