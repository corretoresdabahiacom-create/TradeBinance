import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";

interface TooltipProps {
  label: string;
  children: React.ReactNode;
}

const MARGIN = 8;

/**
 * Explicação curta ativada por clique/toque (hover não existe no celular).
 * Posição calculada na tela: nunca sai pela lateral (no celular de 360 px
 * o balão antigo empurrava a página para o lado) nem pelo topo (o texto
 * mais importante — "o score NÃO é chance de acerto" — ficava cortado).
 */
export function Tooltip({ label, children }: TooltipProps) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number; width: number } | null>(null);
  const id = useId();
  const containerRef = useRef<HTMLSpanElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const tipRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!open) return;
    function handleOutside(event: MouseEvent | TouchEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) setOpen(false);
    }
    function handleKey(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setOpen(false);
        btnRef.current?.focus();
      }
    }
    const close = () => setOpen(false);
    document.addEventListener("mousedown", handleOutside);
    document.addEventListener("touchstart", handleOutside);
    document.addEventListener("keydown", handleKey);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", close, true);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      document.removeEventListener("touchstart", handleOutside);
      document.removeEventListener("keydown", handleKey);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", close, true);
    };
  }, [open]);

  useLayoutEffect(() => {
    if (!open || !btnRef.current) {
      setPos(null);
      return;
    }
    const r = btnRef.current.getBoundingClientRect();
    const width = Math.min(260, window.innerWidth - 2 * MARGIN);
    const left = Math.min(Math.max(MARGIN, r.left + r.width / 2 - width / 2), window.innerWidth - width - MARGIN);
    const h = tipRef.current?.offsetHeight ?? 80;
    const above = r.top - h - 6;
    const top = above >= MARGIN ? above : r.bottom + 6; // sem espaço em cima → abre embaixo
    setPos({ left, top, width });
  }, [open]);

  return (
    <span ref={containerRef} style={{ position: "relative", display: "inline-flex" }}>
      <button
        ref={btnRef}
        type="button"
        className="tooltip-button"
        aria-expanded={open}
        aria-describedby={open ? id : undefined}
        aria-label={`O que é ${label}?`}
        onClick={() => setOpen((v) => !v)}
      >
        ?
      </button>
      {open && (
        <span
          ref={tipRef}
          id={id}
          role="tooltip"
          className="tooltip-bubble"
          style={{ left: pos?.left ?? -9999, top: pos?.top ?? -9999, width: pos?.width ?? 260 }}
        >
          <strong style={{ display: "block", marginBottom: 2 }}>{label}</strong>
          {children}
        </span>
      )}
    </span>
  );
}
