import React from 'react';
import { NotificationSettings } from '../types/signal';
import { ALL_SPOT_PAIRS } from './IaRiskManager';
import { Bell, X, Check, Sliders } from 'lucide-react';

interface NotificationSettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  settings: NotificationSettings;
  onSaveSettings: (newSettings: NotificationSettings) => void;
}

export const NotificationSettingsModal: React.FC<NotificationSettingsModalProps> = ({
  isOpen,
  onClose,
  settings,
  onSaveSettings,
}) => {
  if (!isOpen) return null;

  const togglePair = (pair: string) => {
    const exists = settings.allowedPairs.includes(pair);
    const updated = exists
      ? settings.allowedPairs.filter((p) => p !== pair)
      : [...settings.allowedPairs, pair];
    onSaveSettings({ ...settings, allowedPairs: updated });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm animate-fadeIn">
      <div className="bg-slate-900 border border-slate-800 rounded-2xl max-w-md w-full p-5 shadow-2xl text-white space-y-5">
        
        {/* Modal Header */}
        <div className="flex items-center justify-between border-b border-slate-800 pb-3">
          <div className="flex items-center gap-2">
            <div className="p-2 rounded-xl bg-teal-500/10 border border-teal-500/30 text-teal-400">
              <Bell className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-extrabold text-base text-white">Configurar Notificações Push</h3>
              <p className="text-[11px] text-slate-400">Personalize os filtros para receber alertas de sinal</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="text-slate-400 hover:text-white p-1 rounded-lg hover:bg-slate-800 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Setting 1: Min Confluence Score for Push Alert */}
        <div className="space-y-2">
          <label className="text-xs font-extrabold text-slate-300 block uppercase tracking-wider flex justify-between">
            <span>Score Mínimo para Alerta</span>
            <span className="text-teal-400 font-mono font-bold">Score ≥ {settings.minConfluenceScore}</span>
          </label>
          <div className="grid grid-cols-4 gap-1.5">
            {[50, 70, 80, 90].map((score) => (
              <button
                key={score}
                onClick={() => onSaveSettings({ ...settings, minConfluenceScore: score })}
                className={`py-2 rounded-xl text-xs font-bold transition-all border ${
                  settings.minConfluenceScore === score
                    ? 'bg-teal-500/20 text-teal-300 border-teal-500/40'
                    : 'bg-slate-950 text-slate-400 border-slate-800 hover:text-white'
                }`}
              >
                ≥ {score}
              </button>
            ))}
          </div>
          <p className="text-[10px] text-slate-400">
            Apenas sinais com Score de Confluência igual ou superior a este limite emitirão notificações Push.
          </p>
        </div>

        {/* Setting 2: Per-Pair Notification Selection */}
        <div className="space-y-2 pt-2 border-t border-slate-800">
          <label className="text-xs font-extrabold text-slate-300 block uppercase tracking-wider">
            Pares que Emitirão Notificações ({settings.allowedPairs.length}/{ALL_SPOT_PAIRS.length})
          </label>
          <div className="grid grid-cols-2 gap-2">
            {ALL_SPOT_PAIRS.map((pair) => {
              const isSelected = settings.allowedPairs.includes(pair);
              return (
                <button
                  key={pair}
                  onClick={() => togglePair(pair)}
                  className={`px-3 py-2 rounded-xl text-xs font-bold transition-all border flex items-center justify-between cursor-pointer ${
                    isSelected
                      ? 'bg-teal-500/20 text-teal-300 border-teal-500/40'
                      : 'bg-slate-950 text-slate-500 border-slate-800 hover:text-slate-300'
                  }`}
                >
                  <span>{pair}</span>
                  {isSelected ? (
                    <Check className="w-3.5 h-3.5 text-teal-400" />
                  ) : (
                    <span className="text-[10px] text-slate-600">Off</span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* Modal Footer */}
        <div className="pt-3 border-t border-slate-800 flex justify-end">
          <button
            onClick={onClose}
            className="w-full bg-teal-500 hover:bg-teal-400 text-slate-950 font-extrabold py-2.5 px-4 rounded-xl text-xs transition-all shadow-lg"
          >
            Salvar Preferências de Notificação
          </button>
        </div>

      </div>
    </div>
  );
};
