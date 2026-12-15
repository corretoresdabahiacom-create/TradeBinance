import React from "react";
import { BellRing, ShieldCheck, CheckCircle2, XCircle, Clock, Sparkles } from "lucide-react";
import { Signal, NotificationToast } from "../types";

interface RightPanelProps {
  signals: Signal[];
  toasts: NotificationToast[];
  onSelectSignal: (signal: Signal) => void;
}

export const RightPanel: React.FC<RightPanelProps> = ({ signals, toasts, onSelectSignal }) => {
  const upcomingSignals = signals.slice(0, 4);

  return (
    <section className="w-full xl:w-72 flex flex-col gap-4 shrink-0">
      
      {/* Upcoming Entries Box (5 min advance notice for manual trading) */}
      <div className="bg-gradient-to-br from-[#121421] to-[#0f111a] border border-emerald-500/20 rounded-xl p-4 shadow-xl">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-xs font-bold uppercase tracking-tight text-white flex items-center gap-1.5">
            <Clock className="w-4 h-4 text-emerald-400" />
            Próximas Entradas (5m)
          </h3>
          <div className="flex items-center gap-1">
            <span className="text-[9px] text-gray-400 font-mono">LIVE</span>
            <div className="w-2 h-2 rounded-full bg-red-500 animate-ping" />
          </div>
        </div>

        <p className="text-[10px] text-gray-400 mb-3 leading-relaxed">
          Sinais exibidos com 5 min de antecedência para você preparar a ordem manual na corretora.
        </p>

        <div className="space-y-2.5">
          {upcomingSignals.length === 0 ? (
            <div className="text-center py-6 text-gray-500 text-xs font-mono">
              Nenhuma entrada iminente nos próximos minutos.
            </div>
          ) : (
            upcomingSignals.map((sig, i) => (
              <div
                key={sig.id}
                onClick={() => onSelectSignal(sig)}
                className={`bg-black/40 border border-white/5 rounded-lg p-3 hover:border-emerald-500/30 transition-all cursor-pointer relative group ${
                  i === 0 ? "border-emerald-500/30 bg-emerald-500/[0.03]" : ""
                }`}
              >
                <div className="flex justify-between items-start">
                  <span className="text-xs font-mono font-black text-emerald-400 bg-emerald-400/10 px-2 py-0.5 rounded">
                    {sig.time}
                  </span>
                  <span className="text-[10px] font-mono text-gray-400 bg-white/5 px-1.5 py-0.5 rounded font-bold">
                    {sig.timeframe}
                  </span>
                </div>

                <div className="mt-2">
                  <p className="text-sm font-extrabold text-white font-mono">
                    {sig.iqFormatShort}
                  </p>
                  <div className="flex justify-between items-center mt-1.5 pt-1 border-t border-white/5 font-mono">
                    <p className="text-[10px] text-gray-400 uppercase tracking-wider flex items-center gap-1">
                      <Sparkles className="w-3 h-3 text-emerald-400" />
                      Probabilidade
                    </p>
                    <p className="text-xs font-black text-emerald-400">
                      {sig.assertiveness}%
                    </p>
                  </div>
                </div>

                {i === 0 && (
                  <div className="absolute -right-1 -top-1">
                    <span className="flex h-3 w-3">
                      <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
                      <span className="relative inline-flex rounded-full h-3 w-3 bg-emerald-500" />
                    </span>
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      </div>

      {/* Realtime Notification Logs Feed */}
      <div className="flex-1 bg-[#0f111a] border border-white/5 rounded-xl p-4 overflow-hidden flex flex-col min-h-[220px] shadow-lg">
        <h3 className="text-[10px] text-gray-400 font-bold mb-3 flex items-center gap-2 uppercase tracking-wider">
          <BellRing className="w-3.5 h-3.5 text-blue-400" />
          Log de Alertas & Assertividade
        </h3>

        <div className="flex-1 space-y-2 overflow-y-auto pr-1 custom-scrollbar font-mono">
          {toasts.length === 0 ? (
            <>
              <div className="text-[10px] py-1.5 border-b border-white/5 flex items-center gap-1.5 text-gray-300">
                <span className="text-emerald-400 font-black">[HIT]</span> 12:35 EURJPY, CALL <span className="text-emerald-400 ml-auto font-bold">WIN ✅</span>
              </div>
              <div className="text-[10px] py-1.5 border-b border-white/5 flex items-center gap-1.5 text-gray-300">
                <span className="text-emerald-400 font-black">[HIT]</span> 12:30 GBPUSD, PUT <span className="text-emerald-400 ml-auto font-bold">WIN ✅</span>
              </div>
              <div className="text-[10px] py-1.5 border-b border-white/5 flex items-center gap-1.5 text-gray-300">
                <span className="text-emerald-400 font-black">[HIT]</span> 12:28 AUDCAD, PUT <span className="text-emerald-400 ml-auto font-bold">WIN G1 ⚡</span>
              </div>
              <div className="text-[10px] py-1.5 border-b border-white/5 flex items-center gap-1.5 text-gray-300">
                <span className="text-red-400 font-black">[HIT]</span> 12:22 AUDCAD, PUT <span className="text-red-400 ml-auto font-bold">LOSS ❌</span>
              </div>
              <div className="text-[10px] py-1.5 border-b border-white/5 flex items-center gap-1.5 text-gray-300">
                <span className="text-emerald-400 font-black">[HIT]</span> 12:18 EURUSD, CALL <span className="text-emerald-400 ml-auto font-bold">WIN ✅</span>
              </div>
            </>
          ) : (
            toasts.map((t) => (
              <div key={t.id} className="text-[10px] py-1.5 border-b border-white/5 flex flex-col gap-0.5 text-gray-300 animate-fade-in">
                <div className="flex justify-between items-center font-bold">
                  <span className={t.type === "WIN" ? "text-emerald-400" : t.type === "SIGNAL_ALERT" ? "text-blue-400" : "text-amber-400"}>
                    [{t.type === "WIN" ? "WIN ✅" : t.type === "SIGNAL_ALERT" ? "ALERTA 🚨" : "INFO"}]
                  </span>
                  <span className="text-gray-500">{t.time}</span>
                </div>
                <p className="text-xs font-semibold text-white">{t.title}</p>
                <p className="text-[10px] text-gray-400">{t.message}</p>
              </div>
            ))
          )}
        </div>
      </div>

    </section>
  );
};
