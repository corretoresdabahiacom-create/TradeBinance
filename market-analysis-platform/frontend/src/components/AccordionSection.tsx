import { useId, useState } from "react";

interface AccordionSectionProps {
  title: string;
  defaultOpen?: boolean;
  children: React.ReactNode;
}

export function AccordionSection({ title, defaultOpen = false, children }: AccordionSectionProps) {
  const [open, setOpen] = useState(defaultOpen);
  const id = useId();

  return (
    <div style={{ border: "1px solid var(--border)", borderRadius: "var(--radius)", overflow: "hidden" }}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((v) => !v)}
        style={{
          width: "100%",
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
        }}
      >
        {title}
        <span aria-hidden style={{ color: "var(--text-muted)", fontFamily: "var(--font-display)" }}>
          {open ? "−" : "+"}
        </span>
      </button>
      {open && (
        <div id={id} style={{ padding: "0 14px 14px", fontSize: 13, lineHeight: 1.6, color: "var(--text)" }}>
          {children}
        </div>
      )}
    </div>
  );
}
