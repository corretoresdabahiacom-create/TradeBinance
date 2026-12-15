import React, { useState, useEffect } from 'react';
import { 
  TrendingUp, 
  Bell, 
  BellOff, 
  Volume2, 
  VolumeX, 
  ShieldCheck, 
  User, 
  Sparkles, 
  Clock,
  LogOut,
  Zap,
  Activity,
  Bot,
  BarChart3,
  Calculator,
  Sliders
} from 'lucide-react';
import { UserAuth } from '../types/signal';

interface NavbarProps {
  user: UserAuth;
  onOpenLogin: () => void;
  onOpenPlans: () => void;
  onLogout: () => void;
  soundEnabled: boolean;
  onToggleSound: () => void;
  pushEnabled: boolean;
  onTogglePush: () => void;
  onOpenNotificationSettings?: () => void;
  activeTab: 'dashboard' | 'cataloger' | 'risk-manager' | 'history';
  onTabChange: (tab: 'dashboard' | 'cataloger' | 'risk-manager' | 'history') => void;
}

export const Navbar: React.FC<NavbarProps> = ({
  user,
  onOpenLogin,
  onOpenPlans,
  onLogout,
  soundEnabled,
  onToggleSound,
  pushEnabled,
  onTogglePush,
  onOpenNotificationSettings,
  activeTab,
  onTabChange,
}) => {
  const [timeStr, setTimeStr] = useState<string>('');

  useEffect(() => {
    const updateTime = () => {
      const d = new Date();
      setTimeStr(`${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`);
    };
    updateTime();
    const interval = setInterval(updateTime, 1000);
    return () => clearInterval(interval);
  }, []);

  return (
    <header id="app-header" className="sticky top-0 z-40 bg-slate-900/95 backdrop-blur-md border-b border-slate-800 text-slate-100 shadow-xl">
      <div className="max-w-7xl mx-auto px-2 sm:px-4 lg:px-8">
        <div className="flex items-center justify-between h-16 gap-2 sm:gap-4 overflow-hidden">
          
          {/* Brand & Live Market Status */}
          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-xl bg-gradient-to-tr from-amber-400 via-amber-500 to-yellow-500 flex items-center justify-center text-slate-950 font-black shadow-lg shadow-amber-500/20 shrink-0">
              <TrendingUp className="w-5 h-5 sm:w-6 sm:h-6 text-slate-950 stroke-[2.5]" />
            </div>
            <div>
              <div className="flex items-center gap-1.5">
                <span className="font-extrabold text-base sm:text-lg tracking-tight text-white whitespace-nowrap">
                  Binance Spot IA
                </span>
                <span className="text-[10px] font-bold uppercase tracking-wider bg-amber-500/10 text-amber-400 border border-amber-500/30 px-2 py-0.5 rounded-full hidden sm:flex items-center gap-1 font-mono">
                  <span className="w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse" />
                  Binance WebSocket
                </span>
              </div>
              <p className="text-[11px] text-slate-400 hidden lg:block">
                Sinais e Monitoramento em Tempo Real para Mercado Binance Spot
              </p>
            </div>
          </div>

          {/* Navigation Tabs */}
          <nav className="hidden md:flex items-center gap-1 bg-slate-850 p-1 rounded-xl border border-slate-800">
            <button
              id="tab-dashboard"
              onClick={() => onTabChange('dashboard')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                activeTab === 'dashboard'
                  ? 'bg-amber-400 text-slate-950 shadow-md shadow-amber-500/20'
                  : 'text-slate-300 hover:text-white hover:bg-slate-800'
              }`}
            >
              <Activity className="w-3.5 h-3.5" />
              <span>Dashboard</span>
            </button>

            <button
              id="tab-cataloger"
              onClick={() => onTabChange('cataloger')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                activeTab === 'cataloger'
                  ? 'bg-amber-400 text-slate-950 shadow-md shadow-amber-500/20'
                  : 'text-slate-300 hover:text-white hover:bg-slate-800'
              }`}
            >
              <Bot className="w-3.5 h-3.5" />
              <span>Catalogador Spot</span>
            </button>

            <button
              id="tab-risk-manager"
              onClick={() => onTabChange('risk-manager')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                activeTab === 'risk-manager'
                  ? 'bg-amber-400 text-slate-950 shadow-md shadow-amber-500/20'
                  : 'text-slate-300 hover:text-white hover:bg-slate-800'
              }`}
            >
              <Calculator className="w-3.5 h-3.5" />
              <span>IA Risk Manager</span>
            </button>

            <button
              id="tab-history"
              onClick={() => onTabChange('history')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                activeTab === 'history'
                  ? 'bg-amber-400 text-slate-950 shadow-md shadow-amber-500/20'
                  : 'text-slate-300 hover:text-white hover:bg-slate-800'
              }`}
            >
              <BarChart3 className="w-3.5 h-3.5" />
              <span>Assertividade</span>
            </button>
          </nav>

          {/* Right Controls Area */}
          <div className="flex items-center gap-2 sm:gap-3 overflow-x-auto no-scrollbar whitespace-nowrap py-1">
            
            {/* Live UTC Time */}
            <div className="hidden lg:flex items-center gap-1.5 bg-slate-800/80 px-3 py-1.5 rounded-lg border border-slate-700 text-xs text-slate-300 font-mono shrink-0">
              <Clock className="w-3.5 h-3.5 text-amber-400" />
              <span>{timeStr || '14:35:00'}</span>
            </div>

            {/* Sound Toggle */}
            <button
              id="btn-toggle-sound"
              onClick={onToggleSound}
              title={soundEnabled ? 'Sons de Alerta Ativados' : 'Sons Desativados'}
              className={`p-2 rounded-lg border transition-all shrink-0 ${
                soundEnabled 
                  ? 'bg-amber-500/10 border-amber-500/30 text-white hover:bg-amber-500/20' 
                  : 'bg-slate-800 border-slate-700 text-slate-400 hover:bg-slate-700'
              }`}
            >
              {soundEnabled ? <Volume2 className="w-4 h-4 text-amber-400" /> : <VolumeX className="w-4 h-4" />}
            </button>

            {/* Push Notifications Toggle */}
            <div className="flex items-center gap-1 bg-slate-850 p-1 rounded-xl border border-slate-800">
              <button
                id="btn-toggle-push"
                onClick={onTogglePush}
                title={pushEnabled ? 'Notificações Push Ativadas' : 'Notificações Push Desativadas'}
                className={`p-1.5 rounded-lg border transition-all shrink-0 ${
                  pushEnabled 
                    ? 'bg-teal-500/10 border-teal-500/30 text-white hover:bg-teal-500/20' 
                    : 'bg-slate-800 border-slate-700 text-slate-400 hover:bg-slate-700'
                }`}
              >
                {pushEnabled ? <Bell className="w-4 h-4 text-teal-400" /> : <BellOff className="w-4 h-4" />}
              </button>

              {onOpenNotificationSettings && (
                <button
                  onClick={onOpenNotificationSettings}
                  title="Configurar Alertas e Filtros de Score / Pares"
                  className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 hover:text-teal-400 transition-all shrink-0"
                >
                  <Sliders className="w-4 h-4" />
                </button>
              )}
            </div>

            {/* User Active Plan Badge */}
            <button
              id="btn-open-plans"
              onClick={onOpenPlans}
              className="flex items-center gap-1.5 bg-gradient-to-r from-amber-500/20 to-yellow-500/20 border border-amber-500/30 text-amber-300 px-3 py-1.5 rounded-lg text-xs font-extrabold hover:from-amber-500/30 hover:to-yellow-500/30 transition-all shrink-0"
            >
              <Zap className="w-3.5 h-3.5 text-amber-400 fill-amber-400" />
              <span>Plano {user.plan.name}</span>
            </button>

            {/* Authentication Action */}
            {user.isLoggedIn ? (
              <div className="flex items-center gap-2 shrink-0">
                <div className="hidden sm:block text-right">
                  <div className="text-xs font-bold text-slate-200">{user.name}</div>
                  <div className="text-[10px] text-white font-mono">{user.email}</div>
                </div>
                <button
                  id="btn-logout"
                  onClick={onLogout}
                  title="Sair da Conta"
                  className="p-2 rounded-lg bg-slate-800 border border-slate-700 text-slate-400 hover:text-rose-400 hover:border-rose-500/30 transition-all shrink-0"
                >
                  <LogOut className="w-4 h-4" />
                </button>
              </div>
            ) : (
              <button
                id="btn-open-login"
                onClick={onOpenLogin}
                className="flex items-center gap-1.5 bg-amber-400 hover:bg-amber-300 text-slate-950 font-extrabold px-3.5 py-1.5 rounded-lg text-xs shadow-md shadow-amber-500/20 transition-all shrink-0"
              >
                <User className="w-4 h-4" />
                <span>Entrar</span>
              </button>
            )}

          </div>

        </div>

        {/* Mobile Navigation Tabs with Horizontal Scroll */}
        <div className="md:hidden py-2 border-t border-slate-800 flex items-center gap-1.5 overflow-x-auto no-scrollbar whitespace-nowrap px-1">
          <button
            onClick={() => onTabChange('dashboard')}
            className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-lg transition-all shrink-0 ${
              activeTab === 'dashboard' ? 'bg-amber-400 text-slate-950 shadow-sm' : 'text-slate-400 hover:text-white bg-slate-850'
            }`}
          >
            <Activity className="w-3.5 h-3.5" />
            <span>Dashboard</span>
          </button>
          <button
            onClick={() => onTabChange('cataloger')}
            className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-lg transition-all shrink-0 ${
              activeTab === 'cataloger' ? 'bg-amber-400 text-slate-950 shadow-sm' : 'text-slate-400 hover:text-white bg-slate-850'
            }`}
          >
            <Bot className="w-3.5 h-3.5" />
            <span>Catalogador Spot</span>
          </button>
          <button
            onClick={() => onTabChange('risk-manager')}
            className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-lg transition-all shrink-0 ${
              activeTab === 'risk-manager' ? 'bg-amber-400 text-slate-950 shadow-sm' : 'text-slate-400 hover:text-white bg-slate-850'
            }`}
          >
            <Calculator className="w-3.5 h-3.5" />
            <span>IA Risk Manager</span>
          </button>
          <button
            onClick={() => onTabChange('history')}
            className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-lg transition-all shrink-0 ${
              activeTab === 'history' ? 'bg-amber-400 text-slate-950 shadow-sm' : 'text-slate-400 hover:text-white bg-slate-850'
            }`}
          >
            <BarChart3 className="w-3.5 h-3.5" />
            <span>Assertividade</span>
          </button>
        </div>

      </div>
    </header>
  );
};

