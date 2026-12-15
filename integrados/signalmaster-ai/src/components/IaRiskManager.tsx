import React, { useState } from 'react';
import { Signal, HistoricalStat, RiskStrategySettings } from '../types/signal';
import { getInitialHistoricalStats } from '../utils/marketData';
import { 
  ShieldCheck, 
  Bot, 
  Calculator, 
  AlertTriangle, 
  ArrowUpRight, 
  Sliders, 
  DollarSign,
  TrendingUp,
  Check,
  PauseCircle,
  XCircle,
  Lock,
  RotateCcw,
  BarChart3
} from 'lucide-react';

interface IaRiskManagerProps {
  signals: Signal[];
  onOpenBacktest: (signal: Signal) => void;
  riskState: {
    consecutiveLosses: number;
    dailyLossPercent: number;
    dailyGainPercent: number;
    isCircuitBreakerActive: boolean;
    isDailyStopActive: boolean;
  };
  onUpdateRiskState: (newState: {
    consecutiveLosses: number;
    dailyLossPercent: number;
    dailyGainPercent: number;
    isCircuitBreakerActive: boolean;
    isDailyStopActive: boolean;
  }) => void;
}

export const ALL_SPOT_PAIRS = ['BTC/USDT', 'ETH/USDT', 'SOL/USDT', 'BNB/USDT', 'XRP/USDT'];

export const IaRiskManager: React.FC<IaRiskManagerProps> = ({
  signals,
  onOpenBacktest,
  riskState,
  onUpdateRiskState,
}) => {
  const [historicalStats] = useState<HistoricalStat[]>(getInitialHistoricalStats());

  // Risk & Strategy Input Settings
  const [settings, setSettings] = useState<RiskStrategySettings>({
    selectedPairs: ['BTC/USDT', 'ETH/USDT', 'SOL/USDT'],
    profitTargetAmount: 100,
    profitTargetType: 'USDT',
    profitTargetPeriod: 'Dia',
    bankrollUsdt: 1000,
    riskPerTradePercent: 1.0,
    circuitBreakerConsecutiveLosses: 3,
    circuitBreakerPauseHours: 24,
    dailyStopLossPercent: 5.0,
    profitLockPercent: 10.0,
  });

  // Position Sizing Sample Inputs
  const [customEntryPrice, setCustomEntryPrice] = useState<number>(96500);
  const [customStopLoss, setCustomStopLoss] = useState<number>(95050); // -1.5 ATR (~$1450)
  const [customTakeProfit, setCustomTakeProfit] = useState<number>(98433); // +2.0 ATR (~$1933)
  const [selectedSignalId, setSelectedSignalId] = useState<string>('');

  // Pair Selection Handler
  const togglePairSelection = (pair: string) => {
    setSettings((prev) => {
      const exists = prev.selectedPairs.includes(pair);
      if (exists && prev.selectedPairs.length <= 1) return prev; // Keep at least 1 pair selected
      const updated = exists
        ? prev.selectedPairs.filter((p) => p !== pair)
        : [...prev.selectedPairs, pair];
      return { ...prev, selectedPairs: updated };
    });
  };

  // Populate from active signal
  const handleSelectSignal = (signalId: string) => {
    setSelectedSignalId(signalId);
    const sig = signals.find((s) => s.id === signalId);
    if (sig) {
      setCustomEntryPrice(sig.entryPrice);
      setCustomStopLoss(sig.stopLoss);
      setCustomTakeProfit(sig.takeProfit);
    }
  };

  // Calculate Real Backtest Win Rate across selected pairs
  const selectedStats = historicalStats.filter((stat) => settings.selectedPairs.includes(stat.pair));
  const realWinRateAvg = selectedStats.length > 0
    ? Number((selectedStats.reduce((acc, curr) => acc + curr.winRate, 0) / selectedStats.length).toFixed(1))
    : 78.3;

  // Position Sizing Calculations:
  // 1. Risk Amount (USDT)
  const riskUsdt = Number(((settings.bankrollUsdt * settings.riskPerTradePercent) / 100).toFixed(2));

  // 2. Distance to Stop (USDT per unit)
  const distanceToStop = Math.max(0.0001, customEntryPrice - customStopLoss);

  // 3. Asset Quantity = Risk / Distance
  const assetQuantity = riskUsdt / distanceToStop;

  // 4. Order Total Value (USDT)
  const totalOrderUsdt = assetQuantity * customEntryPrice;

  // 5. Distance to Take Profit
  const distanceToTp = Math.max(0.0001, customTakeProfit - customEntryPrice);

  // 6. R:R Ratio
  const rrRatio = distanceToTp / distanceToStop;

  // 7. Profit at TP
  const profitAtTpUsdt = riskUsdt * rrRatio;

  // 8. Max Simultaneous Operations Recommended
  // Based on max total portfolio exposed risk (max 6% total exposed risk)
  const maxExposedRiskTotalPercent = 6.0;
  const maxSimultaneousOps = Math.max(1, Math.floor(maxExposedRiskTotalPercent / settings.riskPerTradePercent));

  // 9. Real Expectativa Matemática (EM):
  const winDec = realWinRateAvg / 100;
  const lossDec = (100 - realWinRateAvg) / 100;
  const emR = (winDec * rrRatio) - (lossDec * 1.0);
  const emUsdt = emR * riskUsdt;

  // 10. Bankroll Growth Simulation over 30 and 100 trades based on REAL Win Rate:
  const simTrades = [10, 30, 50, 100];
  const growthSimulations = simTrades.map((trades) => {
    const expectedWins = Math.round(trades * winDec);
    const expectedLosses = trades - expectedWins;
    const netReturnUsdt = (expectedWins * profitAtTpUsdt) - (expectedLosses * riskUsdt);
    const finalBankroll = settings.bankrollUsdt + netReturnUsdt;
    const growthPercent = Number(((netReturnUsdt / settings.bankrollUsdt) * 100).toFixed(1));
    return { trades, expectedWins, expectedLosses, netReturnUsdt, finalBankroll, growthPercent };
  });

  // Simulated Test Handlers for Circuit Breaker & Stop Loss
  const triggerLossTest = () => {
    const newLosses = riskState.consecutiveLosses + 1;
    const newDailyLoss = Number((riskState.dailyLossPercent + settings.riskPerTradePercent).toFixed(1));
    const isCb = newLosses >= settings.circuitBreakerConsecutiveLosses;
    const isDs = newDailyLoss >= settings.dailyStopLossPercent;

    onUpdateRiskState({
      ...riskState,
      consecutiveLosses: newLosses,
      dailyLossPercent: newDailyLoss,
      isCircuitBreakerActive: riskState.isCircuitBreakerActive || isCb,
      isDailyStopActive: riskState.isDailyStopActive || isDs,
    });
  };

  const triggerGainTest = () => {
    const newDailyGain = Number((riskState.dailyGainPercent + (settings.riskPerTradePercent * rrRatio)).toFixed(1));
    onUpdateRiskState({
      ...riskState,
      dailyGainPercent: newDailyGain,
    });
  };

  const resetRiskSession = () => {
    onUpdateRiskState({
      consecutiveLosses: 0,
      dailyLossPercent: 0,
      dailyGainPercent: 0,
      isCircuitBreakerActive: false,
      isDailyStopActive: false,
    });
  };

  const isLockProfitActive = riskState.dailyGainPercent >= settings.profitLockPercent;

  return (
    <div className="space-y-6 text-white animate-fadeIn">
      
      {/* Header Banner */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 shadow-xl flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-12 h-12 rounded-2xl bg-amber-500/10 border border-amber-500/30 flex items-center justify-center text-white">
            <Calculator className="w-6 h-6 text-amber-400" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-xl sm:text-2xl font-black text-white">Estratégia e Gestão de Risco</h2>
              <span className="bg-amber-500/10 text-amber-400 border border-amber-500/30 text-xs font-bold px-2.5 py-0.5 rounded-full flex items-center gap-1 font-mono">
                <Bot className="w-3.5 h-3.5" /> Binance Spot Sizing
              </span>
            </div>
            <p className="text-xs text-slate-400 mt-1">
              Painel de parametrização de risco, dimensionamento de posição e trava de segurança diária
            </p>
          </div>
        </div>

        {/* Quick Stats */}
        <div className="bg-slate-950 p-3 rounded-xl border border-slate-800 flex items-center gap-4 text-xs font-mono">
          <div>
            <span className="text-slate-400 block text-[10px] uppercase">Banca Spot</span>
            <span className="font-extrabold text-white text-sm">${settings.bankrollUsdt.toLocaleString()} USDT</span>
          </div>
          <div className="border-l border-slate-800 pl-4">
            <span className="text-slate-400 block text-[10px] uppercase">Risco Max ({settings.riskPerTradePercent}%)</span>
            <span className="font-extrabold text-rose-400 text-sm">${riskUsdt.toFixed(2)} USDT</span>
          </div>
        </div>
      </div>

      {/* Active Circuit Breaker or Daily Stop Lockout Warning Banner */}
      {(riskState.isCircuitBreakerActive || riskState.isDailyStopActive) && (
        <div className="bg-rose-500/15 border-2 border-rose-500/50 p-5 rounded-2xl text-rose-300 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <XCircle className="w-6 h-6 text-rose-400 shrink-0" />
              <h3 className="font-black text-base sm:text-lg text-white">
                🛑 BLOQUEIO DE SEGURANÇA ATIVO NO IA RISK MANAGER
              </h3>
            </div>
            <button
              onClick={resetRiskSession}
              className="bg-rose-500 hover:bg-rose-400 text-slate-950 font-black text-xs px-3 py-1.5 rounded-xl transition-all flex items-center gap-1.5 cursor-pointer shadow-lg"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Reiniciar Sessão de Risco</span>
            </button>
          </div>
          <p className="text-xs text-rose-200/90 leading-relaxed">
            {riskState.isCircuitBreakerActive && `Geração de sinais pausada devido ao Circuit Breaker (${riskState.consecutiveLosses}/${settings.circuitBreakerConsecutiveLosses} losses seguidos). `}
            {riskState.isDailyStopActive && `Geração de sinais bloqueada pelo Stop Loss Diário (-${riskState.dailyLossPercent}% / -${settings.dailyStopLossPercent}% limite). `}
            A busca e exibição de novos sinais permanecerá desativada até você reiniciar a sessão para preservação estrita de capital.
          </p>
        </div>
      )}

      {/* Profit Lock Notification Banner */}
      {isLockProfitActive && !riskState.isCircuitBreakerActive && !riskState.isDailyStopActive && (
        <div className="bg-emerald-500/15 border border-emerald-500/50 p-4 rounded-2xl text-emerald-300 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Lock className="w-5 h-5 text-emerald-400 shrink-0" />
            <div>
              <h4 className="font-extrabold text-sm text-white">🎯 Lock de Lucro Atingido (+{riskState.dailyGainPercent}%)</h4>
              <p className="text-xs text-emerald-200/90">
                Sua meta de ganho diária foi atingida! Recomendamos encerrar as operações por hoje e proteger os lucros obtidos.
              </p>
            </div>
          </div>
          <button
            onClick={resetRiskSession}
            className="bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs px-3 py-1.5 rounded-xl transition-all"
          >
            Resetar Ganho
          </button>
        </div>
      )}

      {/* Main Grid Section */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">

        {/* Column 1: Strategy Inputs (Pares, Metas, Regras de Proteção) */}
        <div className="space-y-6 lg:col-span-1">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 shadow-xl space-y-5">
            <h3 className="font-extrabold text-base text-white flex items-center gap-2 border-b border-slate-800 pb-3">
              <Sliders className="w-5 h-5 text-amber-400" /> Configuração da Estratégia
            </h3>

            {/* Input 1: Multi-select Pairs */}
            <div className="space-y-2">
              <label className="text-xs font-extrabold text-slate-300 block uppercase tracking-wider">
                1. Pares Selecionados ({settings.selectedPairs.length})
              </label>
              <div className="grid grid-cols-2 gap-1.5">
                {ALL_SPOT_PAIRS.map((pair) => {
                  const isSelected = settings.selectedPairs.includes(pair);
                  return (
                    <button
                      key={pair}
                      onClick={() => togglePairSelection(pair)}
                      className={`px-3 py-2 rounded-xl text-xs font-bold transition-all border flex items-center justify-between cursor-pointer ${
                        isSelected
                          ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                          : 'bg-slate-950 text-slate-400 border-slate-800 hover:text-white'
                      }`}
                    >
                      <span>{pair}</span>
                      {isSelected && <Check className="w-3.5 h-3.5 text-amber-400" />}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Input 2: Bankroll & Risk % */}
            <div className="space-y-3 pt-2 border-t border-slate-800">
              <div className="space-y-1">
                <label className="text-xs font-extrabold text-slate-300 block uppercase tracking-wider">
                  2. Saldo Atual (Banca USDT)
                </label>
                <div className="relative">
                  <span className="absolute left-3 top-2.5 text-slate-500 font-mono">$</span>
                  <input
                    type="number"
                    value={settings.bankrollUsdt}
                    onChange={(e) => setSettings({ ...settings, bankrollUsdt: Math.max(10, Number(e.target.value)) })}
                    className="w-full bg-slate-950 border border-slate-700 rounded-xl py-2 pl-7 pr-3 text-white font-mono text-sm focus:border-amber-500 outline-none"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span className="font-extrabold text-slate-300 uppercase tracking-wider">3. Risco por Operação</span>
                  <span className="text-rose-400 font-extrabold">{settings.riskPerTradePercent}% (${riskUsdt} USDT)</span>
                </div>
                <input
                  type="range"
                  min="0.2"
                  max="5.0"
                  step="0.1"
                  value={settings.riskPerTradePercent}
                  onChange={(e) => setSettings({ ...settings, riskPerTradePercent: Number(e.target.value) })}
                  className="w-full accent-amber-500 cursor-pointer"
                />
              </div>
            </div>

            {/* Input 3: Circuit Breaker & Stop Diário Controls */}
            <div className="space-y-3 pt-2 border-t border-slate-800 text-xs">
              
              <div className="space-y-1">
                <label className="font-extrabold text-slate-300 block uppercase tracking-wider">
                  4. Circuit Breaker (Losses Seguidos)
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    min="2"
                    max="5"
                    value={settings.circuitBreakerConsecutiveLosses}
                    onChange={(e) => setSettings({ ...settings, circuitBreakerConsecutiveLosses: Math.max(2, Number(e.target.value)) })}
                    className="w-20 bg-slate-950 border border-slate-700 rounded-xl py-1.5 px-3 text-white font-mono text-center outline-none"
                  />
                  <span className="text-slate-400 text-[11px]">losses seguidos ➔ Pausar {settings.circuitBreakerPauseHours}h</span>
                </div>
              </div>

              <div className="space-y-1">
                <label className="font-extrabold text-slate-300 block uppercase tracking-wider">
                  5. Stop Diário (% de Perda Max)
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    min="1"
                    max="20"
                    step="0.5"
                    value={settings.dailyStopLossPercent}
                    onChange={(e) => setSettings({ ...settings, dailyStopLossPercent: Number(e.target.value) })}
                    className="w-20 bg-slate-950 border border-rose-500/40 rounded-xl py-1.5 px-3 text-rose-300 font-mono text-center outline-none"
                  />
                  <span className="text-slate-400 text-[11px]">% da banca ➔ Bloquear novos sinais</span>
                </div>
              </div>

              <div className="space-y-1">
                <label className="font-extrabold text-slate-300 block uppercase tracking-wider">
                  6. Lock de Lucro Diário (% Ganho)
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    min="2"
                    max="50"
                    step="1"
                    value={settings.profitLockPercent}
                    onChange={(e) => setSettings({ ...settings, profitLockPercent: Number(e.target.value) })}
                    className="w-20 bg-slate-950 border border-emerald-500/40 rounded-xl py-1.5 px-3 text-emerald-300 font-mono text-center outline-none"
                  />
                  <span className="text-slate-400 text-[11px]">% ganho acumulado ➔ Proteger lucro</span>
                </div>
              </div>

            </div>

            {/* Interactive Test / Simulation Buttons */}
            <div className="pt-2 border-t border-slate-800 space-y-2">
              <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">
                Simulador de Teste de Regras em Tempo Real:
              </span>
              <div className="grid grid-cols-2 gap-2 text-xs font-bold">
                <button
                  onClick={triggerLossTest}
                  className="bg-rose-500/20 hover:bg-rose-500/30 text-rose-300 border border-rose-500/40 py-2 px-2.5 rounded-xl transition-all cursor-pointer text-center"
                >
                  +1 Loss Teste
                </button>
                <button
                  onClick={triggerGainTest}
                  className="bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 border border-emerald-500/40 py-2 px-2.5 rounded-xl transition-all cursor-pointer text-center"
                >
                  +1 Win Teste
                </button>
              </div>
            </div>

          </div>
        </div>

        {/* Column 2 & 3: Outputs Calculados + Projeção de Banca REAL */}
        <div className="space-y-6 lg:col-span-2">
          
          {/* Position Sizing Output Summary */}
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 shadow-xl space-y-4">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h3 className="font-extrabold text-base text-white flex items-center gap-2">
                <DollarSign className="w-5 h-5 text-amber-400" />
                Dimensionamento de Posição & Limites Operacionais
              </h3>
              {signals.length > 0 && (
                <select
                  value={selectedSignalId}
                  onChange={(e) => handleSelectSignal(e.target.value)}
                  className="bg-slate-950 border border-slate-700 text-amber-400 font-bold px-3 py-1 rounded-lg text-xs outline-none cursor-pointer"
                >
                  <option value="">Carregar valores de um sinal...</option>
                  {signals.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.pair} — Entrada ${s.entryPrice}
                    </option>
                  ))}
                </select>
              )}
            </div>

            {/* Calculated Output Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs font-mono">
              <div className="bg-slate-950 p-4 rounded-xl border border-slate-800">
                <span className="text-slate-400 text-[10px] uppercase font-sans block">Posição Recomendada (Qtd)</span>
                <span className="font-extrabold text-amber-400 text-lg">
                  {assetQuantity.toFixed(assetQuantity < 1 ? 4 : 2)} un
                </span>
                <span className="text-[10px] text-slate-500 font-sans block mt-0.5">
                  Valor Ordem: ${totalOrderUsdt.toLocaleString('en-US', { maximumFractionDigits: 2 })} USDT
                </span>
              </div>

              <div className="bg-slate-950 p-4 rounded-xl border border-slate-800">
                <span className="text-slate-400 text-[10px] uppercase font-sans block">Ops Simultâneas Máximas</span>
                <span className="font-extrabold text-white text-lg">
                  {maxSimultaneousOps} operações
                </span>
                <span className="text-[10px] text-slate-500 font-sans block mt-0.5">
                  Risco total exposto ≤ 6.0%
                </span>
              </div>

              <div className="bg-slate-950 p-4 rounded-xl border border-slate-800">
                <span className="text-slate-400 text-[10px] uppercase font-sans block">Expectativa Matemática (EM)</span>
                <span className={`font-extrabold text-lg ${emR >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                  {emR >= 0 ? `+${emR.toFixed(2)}R` : `${emR.toFixed(2)}R`}
                </span>
                <span className="text-[10px] text-slate-500 font-sans block mt-0.5">
                  +${emUsdt.toFixed(2)} USDT por trade
                </span>
              </div>
            </div>

            {/* Explicit Notice: NO Martingale Constraint */}
            <div className="bg-amber-500/10 border border-amber-500/30 p-3 rounded-xl flex items-start gap-2 text-xs text-amber-300">
              <ShieldCheck className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <span>
                <strong>Princípio de Proteção Estrita:</strong> Sem aumento de exposição após loss (Martingale / Soros são proibidos nesta ferramenta). O controle de perdas é mantido via disciplina de lote fixo e pausamento automático no Stop Diário.
              </span>
            </div>
          </div>

          {/* Projeção de Crescimento de Banca Baseada na Taxa Real de Backtest */}
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 shadow-xl space-y-4">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div className="flex items-center gap-2">
                <BarChart3 className="w-5 h-5 text-emerald-400" />
                <div>
                  <h3 className="font-extrabold text-base text-white">Projeção Estatística de Crescimento de Banca</h3>
                  <p className="text-[11px] text-slate-400">
                    Calculada estritamente a partir da Taxa de Acerto (Win Rate) REAL de Backtest dos pares selecionados ({realWinRateAvg}%)
                  </p>
                </div>
              </div>
              <span className="bg-emerald-500/10 text-emerald-400 border border-emerald-500/30 text-xs font-mono font-bold px-2.5 py-1 rounded-lg">
                Win Rate Real: {realWinRateAvg}%
              </span>
            </div>

            {/* Simulation Table */}
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs font-mono border-collapse">
                <thead>
                  <tr className="border-b border-slate-800 text-slate-400 uppercase text-[10px] tracking-wider">
                    <th className="py-2.5 px-3">Operações</th>
                    <th className="py-2.5 px-3">Wins Esperados ({realWinRateAvg}%)</th>
                    <th className="py-2.5 px-3">Losses Esperados</th>
                    <th className="py-2.5 px-3">Lucro Líquido Esperado</th>
                    <th className="py-2.5 px-3 text-right">Banca Projetada</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800">
                  {growthSimulations.map((sim) => (
                    <tr key={sim.trades} className="hover:bg-slate-800/40">
                      <td className="py-3 px-3 font-bold text-white font-sans">
                        {sim.trades} operações
                      </td>
                      <td className="py-3 px-3 text-emerald-400 font-bold">
                        {sim.expectedWins} wins (+${(sim.expectedWins * profitAtTpUsdt).toFixed(2)})
                      </td>
                      <td className="py-3 px-3 text-rose-400">
                        {sim.expectedLosses} losses (-${(sim.expectedLosses * riskUsdt).toFixed(2)})
                      </td>
                      <td className="py-3 px-3 text-amber-400 font-bold">
                        +${sim.netReturnUsdt.toFixed(2)} USDT (+{sim.growthPercent}%)
                      </td>
                      <td className="py-3 px-3 text-right font-extrabold text-white text-sm">
                        ${sim.finalBankroll.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <p className="text-[10px] text-slate-400 italic bg-slate-950 p-2.5 rounded-xl border border-slate-800">
              * Nota: As projeções assumem a taxa histórica real de acerto Binance Spot ({realWinRateAvg}%) e relação R:R fixa de 1:{rrRatio.toFixed(2)}. Resultados passados servem como estimativa estatística de vantagem matemática.
            </p>

          </div>

        </div>

      </div>

    </div>
  );
};
