import React, { useState } from "react";
import { Sparkles, Calendar, Copy, Check, BarChart2, Filter, RefreshCw, AlertCircle } from "lucide-react";
import { Signal } from "../types";

interface CatalogerTableProps {
  signals: Signal[];
  loading: boolean;
  market: "REAL" | "OTC" | "DIGITAL" | "BINARIO";
  timeframe: "M1" | "M5" | "M15";
  minWinRate: number;
  onUpdateFilters: (market: any, timeframe: any, minWinRate: number) => void;
  onRefresh: () => void;
  onViewInsight: (signal: Signal) => void;
  onScheduleCalendar: (signal: Signal) => void;
  onOpenCandleChart: (pair: string) => void;
}

export const CatalogerTable: React.FC<CatalogerTableProps> = ({
  signals,
  loading,
  market,
  timeframe,
  minWinRate,
  onUpdateFilters,
  onRefresh,
  onViewInsight,
  onScheduleCalendar,
  onOpenCandleChart,
}) => {
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const handleCopy = (txt: string, id: string) => {
    navigator.clipboard.writeText(txt);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 2000);
  };

  const marketsList: ("REAL" | "OTC" | "DIGITAL" | "BINARIO")[] = ["REAL", "OTC", "DIGITAL", "BINARIO"];
  const timeframesList: ("M1" | "M5" | "M15")[] = ["M1", "M5", "M15"];

  return (
    <section className="flex-1 flex flex-col gap-4 overflow-hidden min-w-0">
      
      {/* Cataloger Main Container */}
      <div className="bg-[#0f111a] border border-white/5 rounded-xl flex-1 flex flex-col overflow-hidden shadow-xl">
        
        {/* Header Bar & Filter Controls */}
        <div className="p-4 border-b border-white/5 flex flex-col xl:flex-row xl:items-center justify-between gap-4 bg-black/20">
          <div>
            <h2 className="text-sm sm:text-base font-bold flex items-center gap-2.5 text-white">
              <span className="w-2 h-2 bg-emerald-500 rounded-full animate-pulse shrink-0" />
              Catalogador & Gerador Integrado (Filtro {minWinRate}%+)
            </h2>
            <p className="text-[10px] sm:text-xs text-gray-400 mt-1">
              Histórico estatístico de pares no mercado {market} com IA generativa (Claude & ChatGPT)
            </p>
          </div>

          {/* Controls Bar */}
          <div className="flex flex-wrap items-center gap-2 sm:gap-3">
            
            {/* Market Selector */}
            <div className="flex items-center bg-black/40 p-1 rounded-lg border border-white/10">
              {marketsList.map((m) => (
                <button
                  key={m}
                  onClick={() => onUpdateFilters(m, timeframe, minWinRate)}
                  className={`px-2.5 py-1 rounded text-[10px] font-mono font-bold transition-all ${
                    market === m
                      ? "bg-emerald-500/20 text-emerald-400 border border-emerald-500/40 shadow"
                      : "text-gray-400 hover:text-white"
                  }`}
                >
                  {m}
                </button>
              ))}
            </div>

            {/* Timeframe Selector */}
            <div className="flex items-center bg-black/40 p-1 rounded-lg border border-white/10">
              {timeframesList.map((tf) => (
                <button
                  key={tf}
                  onClick={() => onUpdateFilters(market, tf, minWinRate)}
                  className={`px-2.5 py-1 rounded text-[10px] font-mono font-bold transition-all ${
                    timeframe === tf
                      ? "bg-blue-500/20 text-blue-400 border border-blue-500/40 shadow"
                      : "text-gray-400 hover:text-white"
                  }`}
                >
                  {tf}
                </button>
              ))}
            </div>

            {/* Probability Filter (90% to 100%) */}
            <div className="flex items-center gap-2 bg-black/40 px-3 py-1 rounded-lg border border-white/10">
              <Filter className="w-3.5 h-3.5 text-emerald-400" />
              <span className="text-[10px] text-gray-400 font-mono hidden sm:inline">Min:</span>
              <select
                value={minWinRate}
                onChange={(e) => onUpdateFilters(market, timeframe, Number(e.target.value))}
                className="bg-transparent text-xs font-mono font-extrabold text-emerald-400 focus:outline-none cursor-pointer"
              >
                <option value={90} className="bg-[#0f111a]">90%+</option>
                <option value={93} className="bg-[#0f111a]">93%+</option>
                <option value={95} className="bg-[#0f111a]">95%+</option>
                <option value={98} className="bg-[#0f111a]">98%+</option>
              </select>
            </div>

            {/* Refresh Button */}
            <button
              onClick={onRefresh}
              disabled={loading}
              title="Recatalogar agora"
              className="p-2 bg-white/5 hover:bg-white/10 text-gray-300 rounded-lg border border-white/10 transition-colors"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin text-emerald-400" : ""}`} />
            </button>

          </div>
        </div>

        {/* Table Body */}
        <div className="flex-1 overflow-auto custom-scrollbar">
          {loading ? (
            <div className="h-64 flex flex-col items-center justify-center gap-3 text-gray-400 font-mono text-xs">
              <RefreshCw className="w-8 h-8 animate-spin text-emerald-500" />
              <span>CATALOGANDO MERCADO E PROCESSANDO CONFLUÊNCIAS IA...</span>
            </div>
          ) : signals.length === 0 ? (
            <div className="h-64 flex flex-col items-center justify-center gap-2 text-gray-500 font-mono text-xs">
              <AlertCircle className="w-8 h-8 text-amber-500/60" />
              <span>Nenhum sinal encontrado acima de {minWinRate}% nesse exato momento.</span>
              <button
                onClick={() => onUpdateFilters(market, timeframe, 90)}
                className="mt-2 px-3 py-1 bg-white/5 hover:bg-white/10 text-emerald-400 rounded text-[10px]"
              >
                Reduzir filtro para 90%+
              </button>
            </div>
          ) : (
            <table className="w-full text-left border-collapse">
              <thead className="bg-black/30 text-[10px] text-gray-400 uppercase sticky top-0 z-10 font-mono">
                <tr>
                  <th className="p-3.5 sm:p-4 font-bold border-b border-white/5">Horário</th>
                  <th className="p-3.5 sm:p-4 font-bold border-b border-white/5">Par</th>
                  <th className="p-3.5 sm:p-4 font-bold border-b border-white/5">Direção</th>
                  <th className="p-3.5 sm:p-4 font-bold border-b border-white/5">TF</th>
                  <th className="p-3.5 sm:p-4 font-bold text-center border-b border-white/5">Probabilidade IA</th>
                  <th className="p-3.5 sm:p-4 font-bold border-b border-white/5 hidden md:table-cell">Formato IQ Option</th>
                  <th className="p-3.5 sm:p-4 font-bold text-right border-b border-white/5">Ações</th>
                </tr>
              </thead>
              <tbody className="text-xs sm:text-sm font-mono divide-y divide-white/5">
                {signals.map((sig, idx) => {
                  const isCall = sig.direction === "CALL";
                  const isHighlight = sig.assertiveness >= 97;

                  return (
                    <tr
                      key={sig.id}
                      className={`hover:bg-white/[0.03] transition-colors ${
                        isHighlight ? "bg-emerald-500/[0.03]" : ""
                      }`}
                    >
                      {/* Horário */}
                      <td className="p-3.5 sm:p-4 text-emerald-400 font-extrabold">
                        {sig.time}
                      </td>

                      {/* Par */}
                      <td className="p-3.5 sm:p-4 font-bold text-white flex items-center gap-1.5">
                        <span>{sig.pair}</span>
                        <button
                          onClick={() => onOpenCandleChart(sig.pair)}
                          title="Ver Gráfico e Indicadores"
                          className="text-gray-500 hover:text-blue-400 transition-colors"
                        >
                          <BarChart2 className="w-3.5 h-3.5" />
                        </button>
                      </td>

                      {/* Direção */}
                      <td className={`p-3.5 sm:p-4 font-black ${isCall ? "text-emerald-400" : "text-red-400"}`}>
                        {isCall ? "🟢 CALL" : "🔴 PUT"}
                      </td>

                      {/* Timeframe */}
                      <td className="p-3.5 sm:p-4 text-gray-400 font-semibold">
                        {sig.timeframe}
                      </td>

                      {/* Score IA */}
                      <td className="p-3.5 sm:p-4 text-center">
                        <span
                          className={`px-2.5 py-1 rounded text-xs font-black border ${
                            sig.assertiveness >= 96
                              ? "bg-emerald-500/15 text-emerald-400 border-emerald-500/30 shadow-sm shadow-emerald-500/20"
                              : "bg-blue-500/10 text-blue-300 border-blue-500/20"
                          }`}
                        >
                          {sig.assertiveness}%
                        </span>
                      </td>

                      {/* IQ Option Literal Formats (Requested by User) */}
                      <td className="p-3.5 sm:p-4 text-gray-300 hidden md:table-cell font-semibold">
                        <div className="flex flex-col gap-1">
                          <span className="text-[11px] text-emerald-400/90">{sig.iqFormatFull}</span>
                          <span className="text-[9px] text-gray-500">{sig.iqFormatShort}</span>
                        </div>
                      </td>

                      {/* Ações */}
                      <td className="p-3.5 sm:p-4 text-right">
                        <div className="flex items-center justify-end gap-1.5 sm:gap-2">
                          
                          {/* Copy IQ Format Button */}
                          <button
                            onClick={() => handleCopy(sig.iqFormatFull, sig.id)}
                            title="Copiar Código IQ"
                            className="p-1.5 bg-white/5 hover:bg-white/15 text-gray-300 rounded transition-colors"
                          >
                            {copiedId === sig.id ? (
                              <Check className="w-3.5 h-3.5 text-emerald-400" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                          </button>

                          {/* AI Deep Insight (Claude & ChatGPT engine) */}
                          <button
                            onClick={() => onViewInsight(sig)}
                            title="Análise IA Claude & ChatGPT"
                            className="p-1.5 bg-blue-500/10 hover:bg-blue-500/25 text-blue-400 border border-blue-500/20 rounded transition-all flex items-center gap-1 text-[10px] font-sans font-bold px-2"
                          >
                            <Sparkles className="w-3.5 h-3.5 text-blue-400 shrink-0" />
                            <span className="hidden lg:inline">IA Análise</span>
                          </button>

                          {/* Google Calendar 1-Click Schedule */}
                          <button
                            onClick={() => onScheduleCalendar(sig)}
                            title="Agendar no Google Agenda (Alerta 5 min antes)"
                            className="p-1.5 bg-emerald-500/10 hover:bg-emerald-500/25 text-emerald-400 border border-emerald-500/20 rounded transition-all flex items-center gap-1 text-[10px] font-sans font-bold px-2"
                          >
                            <Calendar className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                            <span className="hidden xl:inline">Agenda</span>
                          </button>

                        </div>
                      </td>

                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

      </div>

    </section>
  );
};
