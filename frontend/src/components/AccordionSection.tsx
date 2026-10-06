import { useId, useState } from "react";
import { HelpLink } from "../help/HelpContext";
import { SectionBoundary } from "./ErrorBoundary";

interface AccordionSectionProps {
  title: string;
  defaultOpen?: boolean;
  /** Id da seção da Central de Ajuda aberta pelo botão "?" do título. */
  helpId?: string;
  children: React.ReactNode;
}

/**
 * Seção recolhível. O conteúdo continua montado quando fechado (só fica
 * escondido): antes, fechar a seção apagava o que você tinha digitado no
 * editor do robô e o resultado do backtest.
 */
export function AccordionSection({ title, defaultOpen = false, helpId, children }: AccordionSectionProps) {
  const [open, setOpen] = useState(defaultOpen);
  const id = useId();

  return (
    <div style={{ border: "1px solid var(--border)", borderRadius: "var(--radius)", overflow: "hidden" }}>
      <h2 style={{ margin: 0, display: "flex", alignItems: "center", background: "var(--surface)" }}>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen((v) => !v)}
          style={{
            flex: 1,
            minWidth: 0,
            textAlign: "left",
            background: "var(--surface)",
            color: "var(--text)",
            border: "none",
            padding: "12px 14px",
            fontSize: 14,
            fontWeight: 600,
            cursor: "pointer",
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 12,
          }}
        >
          <span>{title}</span>
          <span aria-hidden style={{ color: "var(--text-muted)", fontFamily: "var(--font-display)", flexShrink: 0 }}>
            {open ? "−" : "+"}
          </span>
        </button>
        {helpId && (
          <span style={{ padding: "0 12px 0 4px", display: "inline-flex" }}>
            <HelpLink section={helpId} label={title} />
          </span>
        )}
      </h2>
      <div id={id} hidden={!open} style={{ padding: "0 14px 14px", fontSize: 13, lineHeight: 1.6, color: "var(--text)" }}>
        <SectionBoundary name={title}>{children}</SectionBoundary>
      </div>
    </div>
  );
}
