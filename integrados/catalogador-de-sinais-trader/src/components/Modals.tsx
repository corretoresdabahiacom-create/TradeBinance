import React, { useState } from "react";
import { X, Lock, Mail, ShieldCheck, Sparkles, Check, ArrowRight, KeyRound, AlertCircle, Calendar } from "lucide-react";
import { googleSignIn } from "../lib/auth";

interface ModalsProps {
  activeModal: "LOGIN" | "TERMS" | "FORGOT" | "PRICING" | null;
  onClose: () => void;
  onLoginSuccess: (email: string, name: string) => void;
  onOpenModal: (modal: "LOGIN" | "TERMS" | "FORGOT" | "PRICING") => void;
}

export const Modals: React.FC<ModalsProps> = ({
  activeModal,
  onClose,
  onLoginSuccess,
  onOpenModal,
}) => {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const [successMsg, setSuccessMsg] = useState("");

  if (!activeModal) return null;

  const handleManualLogin = (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg("");
    if (!email || !password) {
      setErrorMsg("Por favor, preencha o e-mail e a senha.");
      return;
    }
    setLoading(true);
    setTimeout(() => {
      setLoading(false);
      const name = email.split("@")[0].toUpperCase();
      onLoginSuccess(email, name);
      onClose();
    }, 800);
  };

  const handleGoogleAuth = async () => {
    setErrorMsg("");
    setLoading(true);
    try {
      const res = await googleSignIn();
      if (res) {
        onLoginSuccess(res.user.email || "trader@pro.ai", res.user.displayName || "Trader VIP");
        onClose();
      }
    } catch (err: any) {
      setErrorMsg("O login com Google foi cancelado ou falhou. Tente o login padrão.");
    } finally {
      setLoading(false);
    }
  };

  const handleForgotPassword = (e: React.FormEvent) => {
    e.preventDefault();
    if (!email) {
      setErrorMsg("Informe seu e-mail cadastrado.");
      return;
    }
    setLoading(true);
    setTimeout(() => {
      setLoading(false);
      setSuccessMsg(`✅ Instruções de redefinição enviadas para ${email}! Verifique sua caixa de entrada.`);
    }, 1000);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md animate-fade-in">
      <div className="relative w-full max-w-lg overflow-hidden bg-[#0f111a] border border-white/10 rounded-2xl shadow-2xl shadow-emerald-500/10 text-gray-200">
        
        {/* Glow accent */}
        <div className="absolute top-0 left-1/4 w-1/2 h-1 bg-gradient-to-r from-emerald-500 via-blue-500 to-emerald-500 blur-sm" />

        {/* Close Button */}
        <button
          onClick={onClose}
          className="absolute top-4 right-4 p-2 text-gray-400 hover:text-white bg-white/5 hover:bg-white/10 rounded-full transition-colors z-10"
        >
          <X className="w-5 h-5" />
        </button>

        {/* ======================= LOGIN MODAL ======================= */}
        {activeModal === "LOGIN" && (
          <div className="p-8">
            <div className="text-center mb-6">
              <div className="w-12 h-12 mx-auto mb-3 bg-gradient-to-br from-emerald-400 to-blue-600 rounded-xl flex items-center justify-center shadow-lg shadow-emerald-500/20">
                <Lock className="w-6 h-6 text-white" />
              </div>
              <h2 className="text-2xl font-black tracking-tight text-white">Acesso Trader Pro AI</h2>
              <p className="text-xs text-gray-400 mt-1">Conecte-se para receber sinais filtrados 90%-100% e agendamento na agenda</p>
            </div>

            {errorMsg && (
              <div className="mb-4 p-3 bg-red-500/10 border border-red-500/30 rounded-lg text-red-400 text-xs flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{errorMsg}</span>
              </div>
            )}

            <form onSubmit={handleManualLogin} className="space-y-4">
              <div>
                <label className="block text-[10px] font-bold uppercase tracking-wider text-gray-400 mb-1">E-mail Profissional</label>
                <div className="relative">
                  <Mail className="absolute left-3 top-3 w-4 h-4 text-gray-500" />
                  <input
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="trader@iqoption.com"
                    className="w-full bg-black/40 border border-white/10 rounded-lg pl-10 pr-4 py-2.5 text-sm text-white focus:outline-none focus:border-emerald-500 transition-colors"
                  />
                </div>
              </div>

              <div>
                <div className="flex justify-between items-center mb-1">
                  <label className="text-[10px] font-bold uppercase tracking-wider text-gray-400">Senha</label>
                  <button
                    type="button"
                    onClick={() => { setErrorMsg(""); setSuccessMsg(""); onOpenModal("FORGOT"); }}
                    className="text-[10px] text-emerald-400 hover:underline"
                  >
                    Esqueci minha senha
                  </button>
                </div>
                <div className="relative">
                  <KeyRound className="absolute left-3 top-3 w-4 h-4 text-gray-500" />
                  <input
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••••••"
                    className="w-full bg-black/40 border border-white/10 rounded-lg pl-10 pr-4 py-2.5 text-sm text-white focus:outline-none focus:border-emerald-500 transition-colors"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full py-3 bg-gradient-to-r from-emerald-500 to-emerald-600 hover:from-emerald-400 hover:to-emerald-500 text-black font-extrabold rounded-lg shadow-lg shadow-emerald-500/25 transition-all uppercase tracking-wider text-xs flex items-center justify-center gap-2"
              >
                {loading ? "Autenticando..." : "Entrar no Painel VIP"}
                <ArrowRight className="w-4 h-4" />
              </button>
            </form>

            <div className="relative my-6 text-center">
              <div className="absolute inset-0 flex items-center"><div className="w-full border-t border-white/10" /></div>
              <span className="relative bg-[#0f111a] px-3 text-[10px] uppercase text-gray-500 font-bold tracking-widest">Ou acesse com 1 clique</span>
            </div>

            <button
              onClick={handleGoogleAuth}
              disabled={loading}
              className="w-full py-2.5 bg-white/5 hover:bg-white/10 border border-white/15 rounded-lg text-xs font-semibold text-white flex items-center justify-center gap-3 transition-colors"
            >
              <svg className="w-4 h-4" viewBox="0 0 24 24">
                <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
                <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z" />
                <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z" />
              </svg>
              Continuar com Google (Ativa Alertas Agenda)
            </button>

            <div className="mt-6 text-center text-[10px] text-gray-500">
              Ao entrar, você aceita nossos{" "}
              <button onClick={() => onOpenModal("TERMS")} className="text-emerald-400 underline hover:text-emerald-300">
                Termos e Condições
              </button>{" "}
              de uso do catalogador.
            </div>
          </div>
        )}

        {/* ======================= FORGOT PASSWORD ======================= */}
        {activeModal === "FORGOT" && (
          <div className="p-8">
            <div className="text-center mb-6">
              <div className="w-12 h-12 mx-auto mb-3 bg-blue-500/20 border border-blue-500/30 rounded-xl flex items-center justify-center text-blue-400">
                <KeyRound className="w-6 h-6" />
              </div>
              <h2 className="text-2xl font-black text-white">Recuperar Senha</h2>
              <p className="text-xs text-gray-400 mt-1">Enviaremos um link de acesso seguro para o seu e-mail cadastrado</p>
            </div>

            {errorMsg && (
              <div className="mb-4 p-3 bg-red-500/10 border border-red-500/30 rounded-lg text-red-400 text-xs">
                {errorMsg}
              </div>
            )}
            {successMsg && (
              <div className="mb-4 p-3 bg-emerald-500/10 border border-emerald-500/30 rounded-lg text-emerald-400 text-xs font-semibold">
                {successMsg}
              </div>
            )}

            <form onSubmit={handleForgotPassword} className="space-y-4">
              <div>
                <label className="block text-[10px] font-bold uppercase tracking-wider text-gray-400 mb-1">E-mail Cadastrado</label>
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="seuemail@exemplo.com"
                  className="w-full bg-black/40 border border-white/10 rounded-lg px-4 py-2.5 text-sm text-white focus:outline-none focus:border-blue-500"
                />
              </div>

              <button
                type="submit"
                disabled={loading || !!successMsg}
                className="w-full py-3 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white font-bold rounded-lg transition-all text-xs uppercase tracking-wider"
              >
                {loading ? "Processando..." : "Enviar Link de Redefinição"}
              </button>
            </form>

            <div className="mt-6 text-center">
              <button
                onClick={() => { setErrorMsg(""); setSuccessMsg(""); onOpenModal("LOGIN"); }}
                className="text-xs text-gray-400 hover:text-white underline"
              >
                Voltar para a tela de Login
              </button>
            </div>
          </div>
        )}

        {/* ======================= TERMS AND CONDITIONS ======================= */}
        {activeModal === "TERMS" && (
          <div className="p-8 max-h-[80vh] flex flex-col">
            <div className="flex items-center gap-3 mb-4 pb-4 border-b border-white/10">
              <ShieldCheck className="w-6 h-6 text-emerald-400" />
              <div>
                <h2 className="text-lg font-bold text-white">Termos e Condições de Uso</h2>
                <p className="text-[10px] text-gray-400">Última atualização: Junho de 2026</p>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto space-y-4 text-xs text-gray-300 pr-2 custom-scrollbar font-sans leading-relaxed">
              <p>
                <strong>1. Natureza do Serviço:</strong> O Trader Pro AI MVP é uma plataforma algorítmica de análise técnica quantitativa e catalogação estatística de pares de moedas para os mercados Real, OTC, Digital e Binário da IQ Option.
              </p>
              <p>
                <strong>2. Operação Manual:</strong> Conforme solicitado em nossa arquitetura V2.0, o sistema <em>não realiza conexões automatizadas ou disparos diretos na conta do usuário</em>. O usuário recebe os alertas com antecedência mínima de 5 minutos e realiza a entrada manualmente em sua respectiva plataforma.
              </p>
              <p>
                <strong>3. Inteligência Artificial:</strong> Nossos insights quantitativos utilizam modelos de inteligência artificial (Gemini 2.5 Flash / GPT-4o) para processar confluências de RSI, MACD e ADX em tempo real. Filtros estatísticos de 90% a 100% visam maximizar a probabilidade de êxito na vela de entrada e eventuais proteções (Gale 1 / Gale 2).
              </p>
              <p>
                <strong>4. Gerenciamento de Risco:</strong> O mercado de renda variável envolve riscos de perda de capital. Nenhum algoritmo ou indicador possui 100% de precisão infalível em todas as condições macroeconômicas. O usuário é o único responsável pelo seu gerenciamento de banca (Stop Win e Stop Loss).
              </p>
              <p>
                <strong>5. Integração com Google Agenda:</strong> Ao autorizar o escopo de calendário do Google, o sistema agenda lembretes automáticos com notificação push prévia de 5 minutos antes de cada oportunidade catalogada.
              </p>
            </div>

            <div className="mt-6 pt-4 border-t border-white/10 flex justify-end">
              <button
                onClick={() => onOpenModal("LOGIN")}
                className="px-6 py-2 bg-emerald-500 hover:bg-emerald-400 text-black font-bold text-xs rounded-lg transition-colors uppercase"
              >
                Estou Ciente e Concordo
              </button>
            </div>
          </div>
        )}

        {/* ======================= PRICING & VIP PLANS ======================= */}
        {activeModal === "PRICING" && (
          <div className="p-8 max-h-[85vh] overflow-y-auto custom-scrollbar">
            <div className="text-center mb-6">
              <div className="inline-flex items-center gap-1.5 px-3 py-1 bg-gradient-to-r from-emerald-500/20 to-blue-500/20 border border-emerald-500/30 rounded-full text-emerald-400 text-[10px] font-extrabold mb-2 uppercase tracking-widest">
                <Sparkles className="w-3.5 h-3.5" />
                Planos Quantitativos VIP
              </div>
              <h2 className="text-2xl font-black text-white">Potencialize Suas Entradas</h2>
              <p className="text-xs text-gray-400 mt-1">Desbloquee o filtro de probabilidade 95%-100% e Alertas Push em Tempo Real</p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              
              {/* PLANO PRO */}
              <div className="bg-black/40 border border-white/10 rounded-xl p-5 flex flex-col justify-between hover:border-emerald-500/40 transition-all">
                <div>
                  <div className="flex justify-between items-start mb-3">
                    <div>
                      <h3 className="text-base font-bold text-white">TRADER PRO</h3>
                      <p className="text-[10px] text-gray-400">Ideal para operações diárias na IQ Option</p>
                    </div>
                    <span className="text-xs font-mono font-bold text-emerald-400 bg-emerald-400/10 px-2 py-0.5 rounded">R$ 97/mês</span>
                  </div>

                  <ul className="space-y-2 text-xs text-gray-300 my-4">
                    <li className="flex items-center gap-2"><Check className="w-4 h-4 text-emerald-400 shrink-0" /> Sinais filtrados 90% a 95%</li>
                    <li className="flex items-center gap-2"><Check className="w-4 h-4 text-emerald-400 shrink-0" /> Mercados Real, OTC, Digital e Binário</li>
                    <li className="flex items-center gap-2"><Check className="w-4 h-4 text-emerald-400 shrink-0" /> Antecedência de 5 minutos no Painel</li>
                    <li className="flex items-center gap-2"><Check className="w-4 h-4 text-emerald-400 shrink-0" /> Notificações Push no Navegador</li>
                  </ul>
                </div>

                <button
                  onClick={() => {
                    alert("🎉 Parabéns! Plano TRADER PRO ativado em modo demonstrativo AI Studio MVP.");
                    onLoginSuccess("assinante.pro@trader.ai", "TRADER PRO VIP");
                    onClose();
                  }}
                  className="w-full py-2.5 bg-white/10 hover:bg-white/20 text-white font-bold rounded-lg text-xs uppercase tracking-wider transition-colors"
                >
                  Assinar Plano Pro
                </button>
              </div>

              {/* PLANO INSTITUCIONAL */}
              <div className="bg-gradient-to-b from-[#121829] to-black/60 border-2 border-emerald-500/60 rounded-xl p-5 flex flex-col justify-between relative shadow-xl shadow-emerald-500/10">
                <div className="absolute -top-3 right-4 bg-gradient-to-r from-emerald-400 to-blue-500 text-black font-black text-[9px] px-2.5 py-0.5 rounded-full uppercase tracking-widest shadow">
                  RECOMENDADO IA
                </div>

                <div>
                  <div className="flex justify-between items-start mb-3">
                    <div>
                      <h3 className="text-base font-bold text-emerald-400">QUANT HEDGE AI</h3>
                      <p className="text-[10px] text-gray-300">Máxima probabilidade com motores Claude & GPT</p>
                    </div>
                    <span className="text-xs font-mono font-bold text-white bg-blue-500/20 px-2 py-0.5 rounded border border-blue-500/30">R$ 197/mês</span>
                  </div>

                  <ul className="space-y-2 text-xs text-gray-200 my-4">
                    <li className="flex items-center gap-2"><Check className="w-4 h-4 text-emerald-400 shrink-0" /> <strong>Filtro Supremo 95% a 100%</strong></li>
                    <li className="flex items-center gap-2"><Check className="w-4 h-4 text-emerald-400 shrink-0" /> Análise profunda por Inteligência Artificial</li>
                    <li className="flex items-center gap-2"><Check className="w-4 h-4 text-emerald-400 shrink-0" /> <strong>Agendamento Direto Google Agenda</strong></li>
                    <li className="flex items-center gap-2"><Check className="w-4 h-4 text-emerald-400 shrink-0" /> Histórico com Gráficos Recharts em Tempo Real</li>
                    <li className="flex items-center gap-2"><Check className="w-4 h-4 text-emerald-400 shrink-0" /> Suporte Prioritário VIP</li>
                  </ul>
                </div>

                <button
                  onClick={() => {
                    alert("🚀 Sensacional! Assinatura QUANT HEDGE AI ativada com sucesso!");
                    onLoginSuccess("hedge.master@quant.ai", "QUANT MASTER VIP");
                    onClose();
                  }}
                  className="w-full py-3 bg-gradient-to-r from-emerald-500 to-blue-600 hover:from-emerald-400 hover:to-blue-500 text-black font-black rounded-lg text-xs uppercase tracking-wider transition-all shadow-lg shadow-emerald-500/30 flex items-center justify-center gap-1.5"
                >
                  <Sparkles className="w-4 h-4" />
                  Desbloquear Acesso Total
                </button>
              </div>

            </div>
          </div>
        )}

      </div>
    </div>
  );
};
