import React from 'react';
import { X, Check, Zap, Sparkles, ShieldCheck } from 'lucide-react';
import { UserPlan } from '../types/signal';

interface PlansModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentPlan: UserPlan;
  onSelectPlan: (planName: 'Free' | 'Pro' | 'VIP AI') => void;
}

export const PlansModal: React.FC<PlansModalProps> = ({
  isOpen,
  onClose,
  currentPlan,
  onSelectPlan,
}) => {
  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 backdrop-blur-sm p-4 overflow-y-auto">
      <div 
        id="modal-plans"
        className="relative w-full max-w-4xl bg-slate-900 border border-slate-800 rounded-2xl shadow-2xl overflow-hidden p-6 sm:p-8 max-h-[90vh] overflow-y-auto"
      >
        <button
          onClick={onClose}
          className="absolute top-4 right-4 text-slate-400 hover:text-white p-1 rounded-lg hover:bg-slate-800 transition-colors"
        >
          <X className="w-5 h-5" />
        </button>

        <div className="text-center mb-8">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 bg-emerald-500/10 border border-emerald-500/30 rounded-full text-xs font-bold text-emerald-400 mb-2">
            <Sparkles className="w-3.5 h-3.5" /> Potencialize seus Sinais de IQ Option
          </div>
          <h2 className="text-2xl sm:text-3xl font-black text-white">Escolha seu Plano de Assertividade</h2>
          <p className="text-xs sm:text-sm text-slate-400 mt-1 max-w-xl mx-auto">
            Acesse filtros de probabilidade até 100%, análise multi-IA em tempo real e timeframes M1, M5 e M15.
          </p>
        </div>

        {/* Plans Grid */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">

          {/* Plan 1: Free */}
          <div className={`rounded-2xl border p-5 flex flex-col justify-between transition-all ${
            currentPlan.name === 'Free' ? 'bg-slate-800/80 border-slate-600 ring-2 ring-slate-500' : 'bg-slate-850 border-slate-800 hover:border-slate-700'
          }`}>
            <div>
              <div className="text-xs font-bold uppercase tracking-wider text-slate-400 mb-1">Iniciante</div>
              <h3 className="text-xl font-extrabold text-white">Plano Gratuito</h3>
              <div className="my-3">
                <span className="text-2xl font-black text-white">R$ 0</span>
                <span className="text-xs text-slate-400"> / sempre</span>
              </div>

              <ul className="space-y-2.5 text-xs text-slate-300 border-t border-slate-800 pt-4 my-4">
                <li className="flex items-center gap-2">
                  <Check className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span>Sinais a partir de <strong>85%</strong> de acerto</span>
                </li>
                <li className="flex items-center gap-2">
                  <Check className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span>Timeframes M5 e M15</span>
                </li>
                <li className="flex items-center gap-2">
                  <Check className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span>2 IAs (Gemini + Claude)</span>
                </li>
                <li className="flex items-center gap-2 text-slate-500">
                  <X className="w-4 h-4 shrink-0" />
                  <span>Sem notificações de 1 min antecedência</span>
                </li>
              </ul>
            </div>

            <button
              onClick={() => { onSelectPlan('Free'); onClose(); }}
              className={`w-full py-2.5 rounded-xl font-bold text-xs transition-all ${
                currentPlan.name === 'Free' 
                  ? 'bg-slate-700 text-slate-300 cursor-default'
                  : 'bg-slate-800 hover:bg-slate-700 text-white border border-slate-700'
              }`}
            >
              {currentPlan.name === 'Free' ? 'Plano Atual' : 'Manter Grátis'}
            </button>
          </div>

          {/* Plan 2: PRO */}
          <div className={`relative rounded-2xl border p-5 flex flex-col justify-between transition-all bg-gradient-to-b from-slate-800/90 to-slate-900 border-emerald-500/50 shadow-xl shadow-emerald-500/10 ${
            currentPlan.name === 'Pro' ? 'ring-2 ring-emerald-500' : ''
          }`}>
            <div className="absolute -top-3 left-1/2 -translate-x-1/2 bg-gradient-to-r from-emerald-500 to-teal-400 text-slate-950 px-3 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider shadow">
              Mais Popular
            </div>

            <div>
              <div className="text-xs font-bold uppercase tracking-wider text-emerald-400 mb-1">Pro Trader</div>
              <h3 className="text-xl font-extrabold text-white">Plano PRO 90%+</h3>
              <div className="my-3">
                <span className="text-3xl font-black text-white">R$ 49</span>
                <span className="text-xs text-slate-400"> / mês</span>
              </div>

              <ul className="space-y-2.5 text-xs text-slate-200 border-t border-slate-800 pt-4 my-4">
                <li className="flex items-center gap-2">
                  <Check className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span>Sinais de <strong>90% a 100%</strong> de assertividade</span>
                </li>
                <li className="flex items-center gap-2">
                  <Check className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span>Timeframes M1, M5 e M15 completos</span>
                </li>
                <li className="flex items-center gap-2">
                  <Check className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span>3 IAs em Consenso (Gemini, Claude, ChatGPT)</span>
                </li>
                <li className="flex items-center gap-2">
                  <Check className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span>Notificações Push & Alerta Sonoro</span>
                </li>
              </ul>
            </div>

            <button
              onClick={() => { onSelectPlan('Pro'); onClose(); }}
              className={`w-full py-2.5 rounded-xl font-bold text-xs transition-all ${
                currentPlan.name === 'Pro' 
                  ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30'
                  : 'bg-gradient-to-r from-emerald-500 to-teal-400 hover:from-emerald-400 hover:to-teal-300 text-slate-950 shadow-lg shadow-emerald-500/20'
              }`}
            >
              {currentPlan.name === 'Pro' ? 'Plano Ativo' : 'Ativar Plano PRO'}
            </button>
          </div>

          {/* Plan 3: VIP AI */}
          <div className={`rounded-2xl border p-5 flex flex-col justify-between transition-all bg-slate-850 border-amber-500/40 hover:border-amber-500/60 ${
            currentPlan.name === 'VIP AI' ? 'ring-2 ring-amber-400' : ''
          }`}>
            <div>
              <div className="text-xs font-bold uppercase tracking-wider text-amber-400 mb-1 flex items-center gap-1">
                <Zap className="w-3 h-3 fill-amber-400" /> Alta Precisão VIP
              </div>
              <h3 className="text-xl font-extrabold text-white">Plano VIP Multi-IA</h3>
              <div className="my-3">
                <span className="text-3xl font-black text-white">R$ 89</span>
                <span className="text-xs text-slate-400"> / mês</span>
              </div>

              <ul className="space-y-2.5 text-xs text-slate-200 border-t border-slate-800 pt-4 my-4">
                <li className="flex items-center gap-2">
                  <Check className="w-4 h-4 text-amber-400 shrink-0" />
                  <span>Sinais <strong>95%+ a 100%</strong> Ultra-Filtrados</span>
                </li>
                <li className="flex items-center gap-2">
                  <Check className="w-4 h-4 text-amber-400 shrink-0" />
                  <span>Consenso das <strong>5 IAs Simultâneas</strong></span>
                </li>
                <li className="flex items-center gap-2 text-slate-300">
                  <span className="text-[10px] font-bold bg-amber-500/20 text-amber-300 px-1.5 py-0.5 rounded">Gemini</span>
                  <span className="text-[10px] font-bold bg-amber-500/20 text-amber-300 px-1.5 py-0.5 rounded">Claude</span>
                  <span className="text-[10px] font-bold bg-amber-500/20 text-amber-300 px-1.5 py-0.5 rounded">ChatGPT</span>
                  <span className="text-[10px] font-bold bg-amber-500/20 text-amber-300 px-1.5 py-0.5 rounded">Grok</span>
                  <span className="text-[10px] font-bold bg-amber-500/20 text-amber-300 px-1.5 py-0.5 rounded">DeepSeek</span>
                </li>
                <li className="flex items-center gap-2">
                  <Check className="w-4 h-4 text-amber-400 shrink-0" />
                  <span>Alerta Antecipado em 1 Minuto + Entrada Exata</span>
                </li>
              </ul>
            </div>

            <button
              onClick={() => { onSelectPlan('VIP AI'); onClose(); }}
              className={`w-full py-2.5 rounded-xl font-bold text-xs transition-all ${
                currentPlan.name === 'VIP AI'
                  ? 'bg-amber-500/20 text-amber-400 border border-amber-500/30'
                  : 'bg-gradient-to-r from-amber-500 to-yellow-400 hover:from-amber-400 hover:to-yellow-300 text-slate-950 shadow-lg shadow-amber-500/20'
              }`}
            >
              {currentPlan.name === 'VIP AI' ? 'Plano Ativo' : 'Ativar VIP Multi-IA'}
            </button>
          </div>

        </div>

        <div className="mt-8 text-center text-xs text-slate-400 flex items-center justify-center gap-2">
          <ShieldCheck className="w-4 h-4 text-emerald-400" />
          <span>Troque de plano a qualquer momento sem custos adicionais de cancelamento.</span>
        </div>

      </div>
    </div>
  );
};
