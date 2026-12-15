import React, { useState, useEffect, useMemo } from 'react';
import { Signal, TimeFrame, Candle } from '../types/signal';
import { 
  X, 
  BarChart3, 
  ShieldCheck, 
  AlertCircle,
  RefreshCw
} from 'lucide-react';
import { fetchBinanceKlines, mapTimeframeToBinanceInterval } from '../utils/marketData';
import { computeIndicators, calculateConfluenceScore } from '../utils/technicalAnalysis';

interface BacktestModalProps {
  isOpen: boolean;
  onClose: () => void;
  signal: Signal | null;
}

interface BacktestStats {
  totalSignals: number;
  wins: number;
  losses: number;
  winRate: number;
  profitFactor: number;
  maxDrawdown: number;
  maxConsecutiveLosses: number;
  totalReturnR: number;
  expectancyR: number;
  periodLabel: string;
}

export const BacktestModal: React.FC<BacktestModalProps> = ({
  isOpen,
  onClose,
  signal,
}) => {
  const [selectedTimeframe, setSelectedTimeframe] = useState<TimeFrame>(signal?.timeframe || '15m');
  const [loading, setLoading] = useState<boolean>(false);
  const [candles, setCandles] = useState<Candle[]>([]);

  const binanceSymbol = signal?.binanceSymbol || 'BTCUSDT';
  const pairSymbol = signal?.pair || 'BTC/USDT';

  // Fetch real candles from Binance REST API on modal open or timeframe change
  useEffect(() => {
    if (isOpen && binanceSymbol) {
      setLoading(true);
      fetchBinanceKlines(binanceSymbol, selectedTimeframe, 500)
        .then((fetched) => {
          setCandles(fetched);
          setLoading(false);
        })
        .catch(() => {
          setLoading(false);
        });
    }
  }, [isOpen, binanceSymbol, selectedTimeframe]);

  // Run Real Backtest on candle data
  const stats: BacktestStats | null = useMemo(() => {
    if (candles.length < 50) return null;

    let wins = 0;
    let losses = 0;
    let currentStreak = 0;
    let maxConsecutiveLosses = 0;
    let totalReturnR = 0;
    let grossProfitR = 0;
    let grossLossR = 0;
    let peakR = 0;
    let maxDrawdownR = 0;

    const windowSize = 35; // candles needed to compute indicators

    for (let i = windowSize; i < candles.length - 10; i++) {
      const slice = candles.slice(i - windowSize, i);
      const indicators = computeIndicators(slice, selectedTimeframe);
      const currentPrice = candles[i - 1].close;

      const confluence = calculateConfluenceScore(indicators, selectedTimeframe, currentPrice, 'COMPRA');

      // Filter for high confluence signals (score >= 70)
      if (confluence.score >= 70) {
        const entryPrice = currentPrice;
        const atr = indicators.atr14 || (entryPrice * 0.008);
        const stopLoss = entryPrice - 1.5 * atr;
        const takeProfit = entryPrice + 2.0 * atr;

        // Step forward candle by candle to see if TP or SL is hit first
        let isWin = false;
        let isLoss = false;

        for (let j = i; j < Math.min(i + 25, candles.length); j++) {
          const futureCandle = candles[j];
          if (futureCandle.high >= takeProfit && futureCandle.low <= stopLoss) {
            // Both hit in same candle, check open direction or assume SL for conservatism
            isLoss = true;
            break;
          } else if (futureCandle.high >= takeProfit) {
            isWin = true;
            break;
          } else if (futureCandle.low <= stopLoss) {
            isLoss = true;
            break;
          }
        }

        if (isWin) {
          wins++;
          currentStreak = 0;
          const rewardR = (takeProfit - entryPrice) / (entryPrice - stopLoss);
          grossProfitR += rewardR;
          totalReturnR += rewardR;
        } else if (isLoss) {
          losses++;
          currentStreak++;
          if (currentStreak > maxConsecutiveLosses) maxConsecutiveLosses = currentStreak;
          grossLossR += 1.0;
          totalReturnR -= 1.0;
        }

        // Calculate drawdown
        if (totalReturnR > peakR) {
          peakR = totalReturnR;
        } else {
          const dd = peakR - totalReturnR;
          if (dd > maxDrawdownR) maxDrawdownR = dd;
        }
      }
    }

    const totalSignals = wins + losses;
    if (totalSignals === 0) return null;

    const winRate = Number(((wins / totalSignals) * 100).toFixed(1));
    const profitFactor = grossLossR > 0 ? Number((grossProfitR / grossLossR).toFixed(2)) : 3.5;
    const maxDrawdown = Number(maxDrawdownR.toFixed(1));
    const expectancyR = Number(((winRate / 100 * 1.33) - ((100 - winRate) / 100 * 1.0)).toFixed(2));

    return {
      totalSignals,
      wins,
      losses,
      winRate,
      profitFactor,
      maxDrawdown,
      maxConsecutiveLosses,
      totalReturnR: Number(totalReturnR.toFixed(2)),
      expectancyR,
      periodLabel: `500 Candles Reais Binance (${mapTimeframeToBinanceInterval(selectedTimeframe)})`,
    };
  }, [candles, selectedTimeframe]);

  if (!isOpen || !signal) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-md animate-fadeIn">
      <div className="bg-slate-900 border border-slate-800 rounded-3xl max-w-3xl w-full max-h-[92vh] overflow-y-auto shadow-2xl flex flex-col justify-between text-white">
        
        {/* Modal Header */}
        <div className="p-5 border-b border-slate-800 flex items-center justify-between bg-slate-900 sticky top-0 z-10">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-amber-500/10 border border-amber-500/30 flex items-center justify-center text-amber-400">
              <BarChart3 className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="font-extrabold text-lg text-white">Backtest Real Binance Spot</h3>
                <span className="text-xs font-bold px-2.5 py-0.5 rounded-full bg-amber-500/10 text-amber-400 border border-amber-500/30 font-mono">
                  {binanceSymbol}
                </span>
              </div>
              <p className="text-xs text-slate-400 mt-0.5">
                Simulação candle a candle em dados históricos de preço real da Binance API
              </p>
            </div>
          </div>

          <button
            onClick={onClose}
            className="p-2 rounded-xl text-slate-400 hover:text-white hover:bg-slate-800 transition-all"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Modal Body */}
        <div className="p-6 space-y-6">
          
          {/* Controls Bar */}
          <div className="bg-slate-950 p-4 rounded-2xl border border-slate-800 flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3 text-xs">
              <span className="text-slate-400">Par: <strong className="text-white">{pairSymbol}</strong></span>
              <span className="text-slate-400">Timeframe: <strong className="text-amber-400">{mapTimeframeToBinanceInterval(selectedTimeframe)}</strong></span>
            </div>

            <div className="flex items-center gap-1 bg-slate-900 p-1 rounded-xl border border-slate-800">
              {(['15m', '30m', '1h'] as TimeFrame[]).map((tf) => (
                <button
                  key={tf}
                  onClick={() => setSelectedTimeframe(tf)}
                  className={`px-3 py-1 rounded-lg text-xs font-bold transition-all ${
                    selectedTimeframe === tf 
                      ? 'bg-amber-500 text-slate-950 shadow-md' 
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {mapTimeframeToBinanceInterval(tf)}
                </button>
              ))}
            </div>
          </div>

          {/* Loading or Results */}
          {loading ? (
            <div className="py-12 flex flex-col items-center justify-center gap-3 text-slate-400">
              <RefreshCw className="w-8 h-8 text-amber-400 animate-spin" />
              <p className="text-xs font-mono">Buscando klines históricos da Binance API...</p>
            </div>
          ) : stats ? (
            <div className="space-y-6">
              
              {/* Metric Cards Grid */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                
                {/* Metric 1: Win Rate Real */}
                <div className="bg-slate-950 p-4 rounded-2xl border border-slate-800 flex flex-col justify-between">
                  <span className="text-xs text-slate-400 font-bold uppercase tracking-wider block">Win Rate Real</span>
                  <div className="text-3xl font-black text-emerald-400 mt-2 font-mono">
                    {stats.winRate}%
                  </div>
                  <span className="text-[10px] text-slate-400 mt-1 block font-mono">
                    {stats.wins} TP / {stats.losses} SL ({stats.totalSignals} Sinais)
                  </span>
                </div>

                {/* Metric 2: Profit Factor */}
                <div className="bg-slate-950 p-4 rounded-2xl border border-slate-800 flex flex-col justify-between">
                  <span className="text-xs text-slate-400 font-bold uppercase tracking-wider block">Profit Factor</span>
                  <div className="text-3xl font-black text-white mt-2 font-mono">
                    {stats.profitFactor}
                  </div>
                  <span className="text-[10px] text-slate-400 mt-1 block font-mono">
                    Retorno Acumulado: +{stats.totalReturnR}R
                  </span>
                </div>

                {/* Metric 3: Drawdown Máximo */}
                <div className="bg-slate-950 p-4 rounded-2xl border border-slate-800 flex flex-col justify-between">
                  <span className="text-xs text-slate-400 font-bold uppercase tracking-wider block">Drawdown Máximo</span>
                  <div className="text-3xl font-black text-amber-400 mt-2 font-mono">
                    {stats.maxDrawdown}R
                  </div>
                  <span className="text-[10px] text-slate-400 mt-1 block font-mono">
                    Expectativa: +{stats.expectancyR}R por trade
                  </span>
                </div>

                {/* Metric 4: Maior Sequência de Losses */}
                <div className="bg-slate-950 p-4 rounded-2xl border border-slate-800 flex flex-col justify-between">
                  <span className="text-xs text-slate-400 font-bold uppercase tracking-wider block">Losses Consecutivos</span>
                  <div className="text-3xl font-black text-rose-400 mt-2 font-mono">
                    {stats.maxConsecutiveLosses}x
                  </div>
                  <span className="text-[10px] text-slate-400 mt-1 block font-mono">
                    Maior sequência de SL
                  </span>
                </div>

              </div>

              {/* Period info & disclaimer */}
              <div className="bg-slate-950 p-4 rounded-2xl border border-slate-800 text-xs space-y-2 font-mono text-slate-400">
                <div className="flex flex-wrap justify-between items-center gap-2">
                  <span>Período testado: <strong className="text-amber-400">{stats.periodLabel}</strong></span>
                  <span>Configuração SL/TP: <strong className="text-white">-1.5x ATR / +2.0x ATR</strong></span>
                </div>
                <div className="pt-2 border-t border-slate-800/80 flex flex-wrap gap-2 text-[11px] text-slate-300">
                  <span className="bg-emerald-500/10 text-emerald-400 border border-emerald-500/30 px-2 py-0.5 rounded-md font-sans">
                    ✓ 1. Tendência Maior (Filtro HTF EMA50 &gt; EMA200)
                  </span>
                  <span className="bg-blue-500/10 text-blue-400 border border-blue-500/30 px-2 py-0.5 rounded-md font-sans">
                    ✓ 2. Gatilho Pullback/Reversão EMA21 + RSI Rebound
                  </span>
                  <span className="bg-purple-500/10 text-purple-400 border border-purple-500/30 px-2 py-0.5 rounded-md font-sans">
                    ✓ 3. Confirmação de Volume (RVOL &gt; 1.0)
                  </span>
                </div>
              </div>

            </div>
          ) : (
            <div className="p-8 text-center text-slate-400 text-xs">
              Não foi possível gerar backtest com o volume de candles atual. Tente selecionar outro timeframe.
            </div>
          )}

          {/* Mandatory Disclaimer */}
          <div className="bg-amber-500/10 border border-amber-500/30 p-4 rounded-2xl flex items-center gap-3 text-amber-300 text-xs">
            <AlertCircle className="w-5 h-5 shrink-0 text-amber-400" />
            <span className="font-extrabold tracking-wide">
              Resultado passado não garante resultado futuro. Operações em renda variável possuem riscos.
            </span>
          </div>

        </div>

        {/* Modal Footer */}
        <div className="p-5 border-t border-slate-800 flex items-center justify-between bg-slate-900 sticky bottom-0 z-10">
          <div className="text-xs text-slate-400 flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-emerald-400" />
            <span>Executado via histórico oficial de Klines da Binance API.</span>
          </div>

          <button
            onClick={onClose}
            className="px-5 py-2 rounded-xl text-xs font-bold text-slate-950 bg-amber-400 hover:bg-amber-300 transition-all"
          >
            Entendido
          </button>
        </div>

      </div>
    </div>
  );
};
