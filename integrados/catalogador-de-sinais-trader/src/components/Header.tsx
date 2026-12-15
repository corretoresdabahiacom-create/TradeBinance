import React from "react";
import { User, LogIn, LogOut, TrendingUp, Sparkles, ShieldAlert } from "lucide-react";
import { UserProfile } from "../types";

interface HeaderProps {
  user: UserProfile;
  onOpenModal: (modal: "LOGIN" | "PRICING") => void;
  onLogout: () => void;
}

export const Header: React.FC<HeaderProps> = ({ user, onOpenModal, onLogout }) => {
  return (
    <header className="h-16 border-b border-white/5 flex items-center justify-between px-4 sm:px-8 bg-[#0a0a0f]/80 backdrop-blur-md sticky top-0 z-30 shrink-0">
      
      {/* Brand & Title */}
      <div className="flex items-center gap-3">
        <div className="w-8 h-8 bg-gradient-to-br from-emerald-400 to-blue-600 rounded-lg flex items-center justify-center shadow-lg shadow-emerald-500/20">
          <TrendingUp className="w-5 h-5 text-white" />
        </div>
        <h1 className="text-lg sm:text-xl font-bold tracking-tight bg-clip-text text-transparent bg-gradient-to-r from-white to-white/60">
          TRADER PRO AI{" "}
          <span className="text-[10px] bg-emerald-500/20 text-emerald-400 px-2 py-0.5 rounded font-mono ml-1.5 border border-emerald-500/30 font-semibold align-middle inline-block">
            V2.0 MVP
          </span>
        </h1>
      </div>

      {/* Market Status & Account Button */}
      <div className="flex items-center gap-3 sm:gap-6">
        
        {/* Status Indicators */}
        <div className="hidden md:flex items-center gap-2">
          <span className="text-xs text-gray-400 font-medium">STATUS MERCADO:</span>
          <div className="flex gap-2 font-mono text-[10px] font-bold">
            <span className="text-emerald-400 bg-emerald-400/10 px-2 py-0.5 rounded border border-emerald-400/20 flex items-center gap-1">
              <span className="w-1.5 h-1.5 bg-emerald-400 rounded-full animate-pulse" />
              REAL: OPEN
            </span>
            <span className="text-blue-400 bg-blue-400/10 px-2 py-0.5 rounded border border-blue-400/20">
              OTC: ACTIVE
            </span>
          </div>
        </div>

        <div className="hidden sm:block h-8 w-px bg-white/10" />

        {/* User Account or Login Action */}
        {user.isLoggedIn ? (
          <div className="flex items-center gap-3">
            <div className="flex flex-col text-right hidden sm:flex">
              <span className="text-xs font-bold text-white leading-tight flex items-center gap-1 justify-end">
                {user.name}
                <Sparkles className="w-3 h-3 text-emerald-400" />
              </span>
              <span className="text-[9px] font-mono text-emerald-400 bg-emerald-500/10 px-1.5 py-0.2 rounded border border-emerald-500/20 inline-block mt-0.5">
                PLANO {user.vipPlan}
              </span>
            </div>

            <button
              onClick={onLogout}
              title="Sair da Conta"
              className="flex items-center gap-2 text-xs text-gray-400 hover:text-red-400 bg-white/5 hover:bg-red-500/10 p-2 rounded-lg border border-white/10 transition-all"
            >
              <LogOut className="w-4 h-4" />
              <span className="hidden sm:inline">Sair</span>
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <button
              onClick={() => onOpenModal("LOGIN")}
              className="flex items-center gap-2 text-xs font-bold text-black bg-gradient-to-r from-emerald-400 to-emerald-500 hover:from-emerald-300 hover:to-emerald-400 px-3.5 py-2 rounded-lg shadow-lg shadow-emerald-500/20 transition-all uppercase tracking-wider"
            >
              <LogIn className="w-4 h-4" />
              <span>Login VIP</span>
            </button>
          </div>
        )}

      </div>

    </header>
  );
};
