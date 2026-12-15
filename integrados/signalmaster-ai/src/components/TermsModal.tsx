import React from 'react';
import { X, ShieldCheck, AlertTriangle } from 'lucide-react';

interface TermsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const TermsModal: React.FC<TermsModalProps> = ({ isOpen, onClose }) => {
  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 backdrop-blur-sm p-4 overflow-y-auto">
      <div 
        id="modal-terms"
        className="relative w-full max-w-2xl bg-slate-900 border border-slate-800 rounded-2xl shadow-2xl overflow-hidden p-6 sm:p-8 max-h-[90vh] flex flex-col"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-800 pb-4 mb-4">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-6 h-6 text-emerald-400" />
            <h2 className="text-xl font-bold text-white">Termos e Condições de Uso</h2>
          </div>
          <button
            onClick={onClose}
            className="text-slate-400 hover:text-white p-1 rounded-lg hover:bg-slate-800 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="overflow-y-auto space-y-4 text-xs sm:text-sm text-slate-300 pr-2">
          
          <div className="p-3 bg-amber-500/10 border border-amber-500/30 rounded-xl text-amber-300 text-xs flex items-start gap-2.5">
            <AlertTriangle className="w-5 h-5 shrink-0 text-amber-400 mt-0.5" />
            <div>
              <strong className="block font-bold">Aviso Importante sobre Gestão de Risco:</strong>
              Opções binárias e mercado OTC envolvem alto risco financeiro. Os sinais emitidos por inteligência artificial possuem caráter meramente informativo e educacional para apoio a decisões manuais na corretora IQ Option.
            </div>
          </div>

          <section className="space-y-2">
            <h3 className="font-bold text-white text-sm">1. Isenção de Conexão com a Corretora</h3>
            <p>
              Este aplicativo opera de forma 100% autônoma como um catalogador e gerador de sinais. O sistema <strong>não realiza conexão direta via API ou credenciais de conta com a corretora IQ Option</strong>, garantindo total privacidade e segurança ao usuário. Todas as operações devem ser realizadas manualmente pelo trader na sua própria conta.
            </p>
          </section>

          <section className="space-y-2">
            <h3 className="font-bold text-white text-sm">2. Metodologia de Consenso de IAs (85% a 100%)</h3>
            <p>
              Os sinais são gerados combinando análise técnica tradicional (RSI, Bandas de Bollinger, MACD, Médias Móveis, Padrões de Velas e Suporte/Resistência) com validação de motores de Inteligência Artificial (Gemini, Claude, ChatGPT, Grok e DeepSeek). Um sinal é liberado para catalogação e alerta apenas quando obtém a aprovação de no mínimo <strong>duas IAs simultaneamente</strong> com taxa de assertividade estimada entre 85% e 100%.
            </p>
          </section>

          <section className="space-y-2">
            <h3 className="font-bold text-white text-sm">3. Antecedência de Alerta (1 Minuto)</h3>
            <p>
              Para permitir tempo hábil de análise e execução manual pelo usuário, o catalogador emite o sinal com <strong>1 minuto de antecedência em relação ao horário de abertura da vela</strong> nos timeframes M1, M5 e M15.
            </p>
          </section>

          <section className="space-y-2">
            <h3 className="font-bold text-white text-sm">4. Responsabilidade do Usuário</h3>
            <p>
              O gerenciamento de banca, aplicação de Stop Loss, Stop Win e estratégias de Martingale (Gale 1) são de inteira responsabilidade do operador. Resultados passados catalogados no histórico não garantem lucros futuros.
            </p>
          </section>

        </div>

        {/* Footer */}
        <div className="border-t border-slate-800 pt-4 mt-4 text-right">
          <button
            onClick={onClose}
            className="bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold px-5 py-2 rounded-xl text-xs transition-colors"
          >
            Li e Concordo com os Termos
          </button>
        </div>

      </div>
    </div>
  );
};
