import React from "react";
import { LayoutDashboard, History, Bell, Sparkles, ShieldCheck, Award } from "lucide-react";
import { HistoricStats } from "../types";

interface SidebarProps {
  activeTab: "DASHBOARD" | "HISTORY" | "NOTIFICATIONS";
  onSelectTab: (tab: "DASHBOARD" | "HISTORY" | "NOTIFICATIONS") => void;
  stats: HistoricStats | null;
  onOpenPricing: () => void;
}

export const Sidebar: React.FC<SidebarProps> = ({
  activeTab,
  onSelectTab,
  stats,
  onOpenPricing,
}) => {
  const winRate = stats ? stats.overallWinRate.toFixed(1) : "96.8";
  const totalTrades = stats ? stats.totalCataloged : 148;
  const totalWins = stats ? (stats.directWins + stats.gale1Wins + stats.gale2Wins) : 142;

  return (
    <aside className="w-full lg:w-56 flex flex-col gap-4 shrink-0">
      
      {/* Quick Stats Box */}
      <div className="bg-[#0f111a] border border-white/5 rounded-xl p-4 flex sm:flex-row lg:flex-col justify-between gap-4 shadow-lg">
        <div className="space-y-1">
          <p className="text-[10px] text-gray-500 uppercase tracking-widest font-bold flex items-center gap-1">
            <Award className="w-3 h-3 text-emerald-400" />
            Assertividade Média
          </p>
          <p className="text-2xl sm:text-3xl font-black text-emerald-400 shadow-emerald-400/20 drop-shadow-sm font-mono">
            {winRate}%
          </p>
        </div>
        
        <div className="hidden sm:block lg:h-px sm:w-px lg:w-full bg-white/10" />

        <div className="space-y-1">
          <p className="text-[10px] text-gray-500 uppercase tracking-widest font-bold">Total Wins (Hoje)</p>
          <div className="flex items-baseline gap-1 font-mono">
            <span className="text-xl font-bold text-white">{totalWins}</span>
            <span className="text-xs text-gray-500">/ {totalTrades} trades</span>
          </div>
        </div>
      </div>

      {/* Navigation Menu */}
      <nav className="flex sm:flex-row lg:flex-col gap-1.5 overflow-x-auto pb-1 lg:pb-0">
        <button
          onClick={() => onSelectTab("DASHBOARD")}
          className={`flex-1 lg:flex-none px-3.5 py-2.5 rounded-lg text-xs sm:text-sm font-semibold flex items-center gap-3 transition-all whitespace-nowrap ${
            activeTab === "DASHBOARD"
              ? "bg-white/10 text-white border border-white/15 shadow-lg shadow-black/40"
              : "text-gray-400 hover:text-gray-200 hover:bg-white/5"
          }`}
        >
          <LayoutDashboard className={`w-4 h-4 ${activeTab === "DASHBOARD" ? "text-emerald-400" : ""}`} />
          Dashboard Principal
        </button>

        <button
          onClick={() => onSelectTab("HISTORY")}
          className={`flex-1 lg:flex-none px-3.5 py-2.5 rounded-lg text-xs sm:text-sm font-semibold flex items-center gap-3 transition-all whitespace-nowrap ${
            activeTab === "HISTORY"
              ? "bg-white/10 text-white border border-white/15 shadow-lg shadow-black/40"
              : "text-gray-400 hover:text-gray-200 hover:bg-white/5"
          }`}
        >
          <History className={`w-4 h-4 ${activeTab === "HISTORY" ? "text-emerald-400" : ""}`} />
          Histórico & Gráficos
        </button>

        <button
          onClick={() => onSelectTab("NOTIFICATIONS")}
          className={`flex-1 lg:flex-none px-3.5 py-2.5 rounded-lg text-xs sm:text-sm font-semibold flex items-center gap-3 transition-all whitespace-nowrap ${
            activeTab === "NOTIFICATIONS"
              ? "bg-white/10 text-white border border-white/15 shadow-lg shadow-black/40"
              : "text-gray-400 hover:text-gray-200 hover:bg-white/5"
          }`}
        >
          <Bell className={`w-4 h-4 ${activeTab === "NOTIFICATIONS" ? "text-emerald-400" : ""}`} />
          Notificações Log
        </button>
      </nav>

      {/* VIP Plan Promo Box */}
      <div className="mt-auto hidden lg:block bg-gradient-to-t from-blue-600/10 via-[#0f111a] to-transparent p-4 rounded-xl border border-blue-500/20 shadow-xl">
        <div className="flex items-center gap-1.5 text-blue-400 mb-1">
          <Sparkles className="w-3.5 h-3.5 animate-spin" />
          <p className="text-xs font-bold tracking-wide">PLANO QUANT AI</p>
        </div>
        <p className="text-[10px] text-gray-400 mb-3 leading-relaxed">
          Análise Claude 3.5 & GPT-4o ativa com filtro estrito 90%-100%
        </p>
        <button
          onClick={onOpenPricing}
          className="w-full py-2.5 bg-gradient-to-r from-blue-600 to-blue-500 hover:from-blue-500 hover:to-blue-400 text-white text-[10px] font-extrabold rounded uppercase tracking-wider transition-all shadow-md shadow-blue-500/20"
        >
          Assinar Plano VIP
        </button>
      </div>

    </aside>
  );
};
