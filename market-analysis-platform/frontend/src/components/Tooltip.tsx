import { useEffect, useId, useRef, useState } from "react";

interface TooltipProps {
  label: string;
  children: React.ReactNode;
}

/**
 * Tooltip ativado por clique/toque, não apenas hover — hover sozinho não
 * funciona em telas touch (celular), e a Etapa 11 exige que a interface
 * funcione bem em desktop E celular.
 */
export function Tooltip({ label, children }: TooltipProps) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const containerRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!open) return;

    function handleOutside(event: MouseEvent | TouchEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    }
    function handleKey(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }

    document.addEventListener("mousedown", handleOutside);
    document.addEventListener("touchstart", handleOutside);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      document.removeEventListener("touchstart", handleOutside);
      document.removeEventListener("keydown", handleKey);
    };
  }, [open]);

  return (
    <span ref={containerRef} style={{ position: "relative", display: "inline-flex" }}>
      <button
        type="button"
        aria-describedby={open ? id : undefined}
        aria-label={`O que é ${label}?`}
        onClick={() => setOpen((v) => !v)}
        style={{
          background: "none",
          border: "1px solid var(--border)",
          color: "var(--text-muted)",
          borderRadius: "999px",
          width: 16,
          height: 16,
          fontSize: 10,
          lineHeight: "14px",
          cursor: "pointer",
          marginLeft: 4,
          padding: 0,
        }}
      >
        ?
      </button>
      {open && (
        <span
          id={id}
          role="tooltip"
          style={{
            position: "absolute",
            bottom: "calc(100% + 6px)",
            left: 0,
            zIndex: 20,
            width: 220,
            background: "var(--surface-raised)",
            border: "1px solid var(--border)",
            borderRadius: "var(--radius)",
            padding: "8px 10px",
            fontSize: 12,
            lineHeight: 1.4,
            color: "var(--text)",
            fontFamily: "var(--font-body)",
            boxShadow: "0 4px 12px rgba(0,0,0,0.4)",
          }}
        >
          {children}
        </span>
      )}
    </span>
  );
}
