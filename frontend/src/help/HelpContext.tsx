import { createContext, useCallback, useContext, useMemo, useState } from "react";
import { HelpDialog } from "./HelpDialog";

interface HelpApi {
  /** Abre a ajuda. Com `sectionId`, já rola até a seção correspondente. */
  openHelp: (sectionId?: string) => void;
}

const HelpCtx = createContext<HelpApi>({ openHelp: () => {} });

export function useHelp(): HelpApi {
  return useContext(HelpCtx);
}

export function HelpProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<{ open: boolean; section?: string; nonce: number }>({ open: false, nonce: 0 });
  const openHelp = useCallback((section?: string) => setState((s) => ({ open: true, section, nonce: s.nonce + 1 })), []);
  const api = useMemo(() => ({ openHelp }), [openHelp]);
  return (
    <HelpCtx.Provider value={api}>
      {children}
      <HelpDialog
        open={state.open}
        initialSection={state.section}
        nonce={state.nonce}
        onClose={() => setState((s) => ({ ...s, open: false }))}
      />
    </HelpCtx.Provider>
  );
}

/** Botão principal "Ajuda" (fica no topo do painel). */
export function HelpButton() {
  const { openHelp } = useHelp();
  return (
    <button type="button" className="help-main-button" onClick={() => openHelp()} aria-haspopup="dialog">
      <span aria-hidden className="help-main-button__icon">?</span>
      Ajuda
    </button>
  );
}

/** Botãozinho "?" ao lado de um título, que abre a ajuda já na seção certa. */
export function HelpLink({ section, label }: { section: string; label: string }) {
  const { openHelp } = useHelp();
  return (
    <button
      type="button"
      className="help-link"
      onClick={(e) => {
        e.stopPropagation();
        openHelp(section);
      }}
      aria-label={`Ajuda: ${label}`}
      title={`Ajuda: ${label}`}
    >
      ?
    </button>
  );
}
