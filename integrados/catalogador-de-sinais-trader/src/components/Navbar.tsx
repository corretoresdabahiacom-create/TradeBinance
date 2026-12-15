import React, { useState, useEffect } from "react";
import { UserProfile } from "../types";
import { Calendar, Bell, ShieldCheck, Sparkles, LogIn, LogOut, Award, Clock } from "lucide-react";

interface NavbarProps {
  user: UserProfile;
  unreadCount: number;
  onOpenLogin: () => void;
  onOpenPlans: () => void;
  onOpenTerms: () => void;
  onLogout: () => void;
  onToggleNotifications: () => void;
  isPushEnabled: boolean;
}

export const Navbar: React.FC<NavbarProps> = ({
  user,
  unreadCount,
  onOpenLogin,
  onOpenPlans,
  onOpenTerms,
  onLogout,
  onToggleNotifications,
  isPushEnabled
}) => {
  const [currentTime, setCurrentTime] = useState<string>("");

  useEffect(() => {
    const updateClock = () => {
      const now = new Date();
      const timeStr = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      setCurrentTime(timeStr);
    };
    updateClock();
    const timer = setInterval(updateClock, 1000);
    return () => clearInterval(timer);
  }, []);

  return (
    <header className="sticky top-0 z-40 bg-slate-950/90 backdrop-blur-md border-b border-slate-800 px-4 py-3 shadow-xl">
      <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-4">
        
        {/* Logo & Brand */}
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-emerald-500 to-teal-700 flex items-center justify-center shadow-lg shadow-emerald-500/20">
            <Sparkles className="w-6 h-6 text-white animate-pulse" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-lg font-bold tracking-tight text-white font-sans">
                TRADER PRO <span className="text-emerald-400">IA</span>
              </h1>
              <span className="text-[10px] uppercase font-mono px-2 py-0.5 rounded bg-emerald-950 border border-emerald-500/40 text-emerald-300 font-bold">
                Catalogador 90%-100%
              </span>
            </div>
            <p className="text-xs text-slate-400 hidden sm:block">
              MVP Automatizado • Operações Manuais IQ Option
            </p>
          </div>
        </div>

        {/* Live Trading Clock & Status Badge */}
        <div className="flex items-center gap-4 bg-slate-900/80 border border-slate-800 px-3 py-1.5 rounded-lg">
          <div className="flex items-center gap-1.5 text-slate-300 font-mono text-sm font-bold">
            <Clock className="w-4 h-4 text-emerald-400" />
            <span>{currentTime || "12:12:00"}</span>
          </div>
          <div className="h-4 w-[1px] bg-slate-700" />
          <div className="flex items-center gap-1.5 text-xs font-medium text-emerald-400">
            <span className="w-2 h-2 rounded-full bg-emerald-500 animate-ping" />
            <span>Mercado Aberto / OTC Ativo</span>
          </div>
        </div>

        {/* Actions & User Controls */}
        <div className="flex items-center gap-2 sm:gap-3">
          
          {/* Calendar Connect Indicator */}
          <div className="hidden md:flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-800 text-xs text-slate-300" title="Google Agenda Integrado">
            <Calendar className="w-4 h-4 text-blue-400" />
            <span>Google Agenda: <strong className="text-emerald-400">Pronto</strong></span>
          </div>

          {/* Push Notifications Toggle */}
          <button 
            onClick={onToggleNotifications}
            className={`relative p-2 rounded-lg border transition-all ${
              isPushEnabled 
                ? "bg-emerald-950/60 border-emerald-500/50 text-emerald-400" 
                : "bg-slate-900 border-slate-800 text-slate-400 hover:text-white"
            }`}
            title={isPushEnabled ? "Notificações Push Ativas (Alerta 5 min)" : "Ativar Notificações"}
          >
            <Bell className="w-5 h-5" />
            {unreadCount > 0 && (
              <span className="absolute -top-1 -right-1 w-5 h-5 rounded-full bg-red-500 text-white text-[10px] font-bold flex items-center justify-center animate-bounce">
                {unreadCount}
              </span>
            )}
          </button>

          {/* VIP Plan CTA */}
          <button
            onClick={onOpenPlans}
            className="flex items-center gap-1.5 bg-gradient-to-r from-amber-500 to-amber-600 hover:from-amber-400 hover:to-amber-500 text-slate-950 font-bold text-xs px-3 py-2 rounded-lg shadow-lg shadow-amber-500/10 transition-transform active:scale-95"
          >
            <Award className="w-4 h-4" />
            <span className="hidden sm:inline">Assinar Plano</span> VIP
          </button>

          {/* Terms & Conditions Link */}
          <button
            onClick={onOpenTerms}
            className="p-2 text-slate-400 hover:text-white transition-colors text-xs flex items-center gap-1"
            title="Termos e Condições"
          >
            <ShieldCheck className="w-4 h-4" />
            <span className="hidden xl:inline">Termos</span>
          </button>

          {/* Auth Button */}
          {user.isLoggedIn ? (
            <div className="flex items-center gap-2 bg-slate-900 border border-slate-800 px-3 py-1.5 rounded-lg">
              <div className="text-right hidden sm:block">
                <p className="text-xs font-bold text-white truncate max-w-[100px]">{user.name}</p>
                <p className="text-[10px] text-emerald-400 font-mono font-bold">PLANO {user.vipPlan}</p>
              </div>
              <button
                onClick={onLogout}
                className="p-1 text-slate-400 hover:text-red-400 transition-colors"
                title="Sair da conta"
              >
                <LogOut className="w-4 h-4" />
              </button>
            </div>
          ) : (
            <button
              onClick={onOpenLogin}
              className="flex items-center gap-1.5 bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs px-3.5 py-2 rounded-lg transition-all shadow-lg shadow-emerald-600/20 active:scale-95"
            >
              <LogIn className="w-4 h-4" />
              <span>Login</span>
            </button>
          )}

        </div>

      </div>
    </header>
  );
};
