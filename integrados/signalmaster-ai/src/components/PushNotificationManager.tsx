import React, { useEffect } from 'react';
import { Signal } from '../types/signal';
import { Bell, Sparkles, ArrowUpRight, ArrowDownRight, X, Volume2 } from 'lucide-react';

interface PushNotificationManagerProps {
  activeSignal: Signal | null;
  pushEnabled: boolean;
  minNotificationScore?: number;
  allowedPairs?: string[];
  onDismiss: () => void;
}

export const PushNotificationManager: React.FC<PushNotificationManagerProps> = ({
  activeSignal,
  pushEnabled,
  minNotificationScore = 80,
  allowedPairs,
  onDismiss,
}) => {

  const isEligibleForPush = 
    activeSignal && 
    pushEnabled && 
    activeSignal.confluenceScore >= minNotificationScore &&
    (!allowedPairs || allowedPairs.length === 0 || allowedPairs.includes(activeSignal.pair));

  useEffect(() => {
    if (isEligibleForPush && 'Notification' in window) {
      if (Notification.permission === 'granted') {
        new Notification(`🎯 Sinal Binance Spot: ${activeSignal.pair}`, {
          body: `Score de Confluência: ${activeSignal.confluenceScore}/100 | Entrada: $${activeSignal.entryPrice} (TF ${activeSignal.timeframe})\n${activeSignal.scoreClassification}`,
          icon: '/favicon.ico',
        });
      } else if (Notification.permission !== 'denied') {
        Notification.requestPermission();
      }
    }
  }, [activeSignal, isEligibleForPush]);

  if (!isEligibleForPush) return null;

  return (
    <div className="fixed bottom-3 left-3 right-3 sm:left-auto sm:right-5 sm:bottom-5 z-50 max-w-sm sm:w-full mx-auto sm:mx-0 bg-slate-900 border border-amber-500/40 rounded-2xl shadow-2xl overflow-hidden p-3.5 text-white">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-2">
          <div className="w-8 h-8 rounded-xl bg-amber-500/20 text-amber-400 border border-amber-500/40 flex items-center justify-center font-bold">
            <Bell className="w-4 h-4 text-amber-400" />
          </div>
          <div>
            <span className="text-[10px] font-bold text-amber-400 uppercase tracking-wider block">
              Sinal Confluência Binance Spot
            </span>
            <h4 className="font-extrabold text-sm text-white">{activeSignal.pair}</h4>
          </div>
        </div>

        <button
          onClick={onDismiss}
          className="text-slate-400 hover:text-white p-1 rounded-lg hover:bg-slate-800 transition-colors"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="mt-3 bg-slate-850 p-2.5 rounded-xl border border-slate-800 flex items-center justify-between">
        <div className="px-2.5 py-1 rounded-lg font-bold text-xs bg-amber-500/20 text-amber-300 border border-amber-500/40 flex items-center gap-1">
          <ArrowUpRight className="w-3.5 h-3.5 text-amber-400" />
          <span>COMPRA SPOT</span>
        </div>

        <span className="font-mono text-xs font-bold text-slate-200">
          ${activeSignal.entryPrice ? activeSignal.entryPrice.toLocaleString('en-US') : ''}
        </span>

        <span className="font-bold text-xs text-amber-400 bg-amber-500/10 px-2 py-0.5 rounded border border-amber-500/30">
          Score {activeSignal.confluenceScore}/100
        </span>
      </div>

      <p className="mt-2 text-[11px] text-slate-300 italic truncate">
        "{activeSignal.reasoning}"
      </p>

    </div>
  );
};
