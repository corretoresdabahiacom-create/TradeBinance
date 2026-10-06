import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { HELP_GROUPS, HELP_SECTIONS } from "./helpContent";

interface Props {
  open: boolean;
  initialSection?: string;
  nonce: number;
  onClose: () => void;
}

const normalize = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "");

/**
 * Central de ajuda. Usa o <dialog> nativo (Esc fecha, foco fica preso
 * dentro, funciona com leitor de tela). Todas as seções ficam
 * renderizadas; a busca filtra pelo texto visível de cada uma.
 */
export function HelpDialog({ open, initialSection, nonce, onClose }: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const sectionRefs = useRef<Record<string, HTMLElement | null>>({});
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<Set<string> | null>(null);
  const [current, setCurrent] = useState<string>(HELP_SECTIONS[0].id);
  /** Depois de um clique no índice, a rolagem não muda o destaque por um instante (evita destacar a seção vizinha). */
  const lockUntil = useRef(0);
  /** Onde o clique COMEÇOU — arrastar do campo de busca até o fundo escuro não fecha a ajuda. */
  const pressStartedOnBackdrop = useRef(false);

  // Abrir / fechar o diálogo nativo; a página de trás não rola enquanto a ajuda está aberta.
  useEffect(() => {
    const d = dialogRef.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, [open]);

  // Ir para a seção pedida (a cada abertura).
  useEffect(() => {
    if (!open) return;
    setQuery("");
    const target = initialSection && sectionRefs.current[initialSection] ? initialSection : null;
    requestAnimationFrame(() => {
      if (target) {
        sectionRefs.current[target]?.scrollIntoView({ block: "start" });
        setCurrent(target);
      } else if (contentRef.current) {
        contentRef.current.scrollTop = 0;
        setCurrent(HELP_SECTIONS[0].id);
      }
    });
  }, [open, initialSection, nonce]);

  // Busca pelo texto real de cada seção.
  useLayoutEffect(() => {
    const q = normalize(query.trim());
    if (!q) {
      setMatches(null);
      return;
    }
    const words = q.split(/\s+/);
    const hit = new Set<string>();
    for (const s of HELP_SECTIONS) {
      const text = normalize(`${s.title} ${s.keywords} ${sectionRefs.current[s.id]?.textContent ?? ""}`);
      if (words.every((w) => text.includes(w))) hit.add(s.id);
    }
    setMatches(hit);
    if (contentRef.current) contentRef.current.scrollTop = 0;
  }, [query]);

  // Destaca no índice a seção que está no topo da área de leitura.
  useEffect(() => {
    const root = contentRef.current;
    if (!root || !open) return;
    const onScroll = () => {
      if (Date.now() < lockUntil.current) return;
      const top = root.getBoundingClientRect().top + 48;
      let cur = HELP_SECTIONS[0].id;
      for (const s of HELP_SECTIONS) {
        const el = sectionRefs.current[s.id];
        if (!el || el.hidden) continue;
        if (el.getBoundingClientRect().top <= top) cur = s.id;
        else break;
      }
      setCurrent(cur);
    };
    root.addEventListener("scroll", onScroll, { passive: true });
    return () => root.removeEventListener("scroll", onScroll);
  }, [open]);

  const goTo = (id: string) => {
    const el = sectionRefs.current[id];
    lockUntil.current = Date.now() + 900;
    el?.scrollIntoView({ block: "start", behavior: "smooth" });
    setCurrent(id);
    // Leva o foco ao título da seção (leitor de tela e teclado continuam dali).
    el?.querySelector<HTMLElement>("h3")?.focus({ preventScroll: true });
  };

  const visibleSections = HELP_SECTIONS.filter((s) => !matches || matches.has(s.id));

  return (
    <dialog
      ref={dialogRef}
      className="help-dialog"
      aria-labelledby="help-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onMouseDown={(e) => {
        pressStartedOnBackdrop.current = e.target === dialogRef.current;
      }}
      onClick={(e) => {
        if (e.target === dialogRef.current && pressStartedOnBackdrop.current) onClose();
        pressStartedOnBackdrop.current = false;
      }}
    >
      <div className="help-shell">
        <header className="help-header">
          <h2 id="help-title">Central de ajuda</h2>
          <input
            type="search"
            className="help-search"
            placeholder="Buscar (ex.: stop, ADMIN_TOKEN, 451, martelo)"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Buscar na ajuda"
          />
          <button type="button" className="help-close" onClick={onClose} aria-label="Fechar ajuda">
            ✕
          </button>
        </header>

        <label className="help-mobile-nav">
          <span className="visually-hidden">Ir para a seção</span>
          <select value={current} onChange={(e) => goTo(e.target.value)}>
            {HELP_GROUPS.map((g) => (
              <optgroup key={g} label={g}>
                {visibleSections
                  .filter((s) => s.group === g)
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.title}
                    </option>
                  ))}
              </optgroup>
            ))}
          </select>
        </label>

        <div className="help-body">
          <nav className="help-nav" aria-label="Seções da ajuda">
            {HELP_GROUPS.map((g) => {
              const items = visibleSections.filter((s) => s.group === g);
              if (items.length === 0) return null;
              return (
                <div key={g} className="help-nav__group">
                  <div className="help-nav__group-title">{g}</div>
                  {items.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      className={`help-nav__item${current === s.id ? " is-current" : ""}`}
                      aria-current={current === s.id ? "true" : undefined}
                      onClick={() => goTo(s.id)}
                    >
                      {s.title}
                    </button>
                  ))}
                </div>
              );
            })}
          </nav>

          <div ref={contentRef} className="help-content" tabIndex={-1}>
            {matches && matches.size === 0 && (
              <div className="help-empty">Nada encontrado para “{query}”. Tente outra palavra (ex.: “senha”, “binance”, “erro”).</div>
            )}
            {HELP_SECTIONS.map((s) => (
              <section
                key={s.id}
                id={`ajuda-${s.id}`}
                data-section={s.id}
                ref={(el) => {
                  sectionRefs.current[s.id] = el;
                }}
                className="help-section"
                hidden={matches !== null && !matches.has(s.id)}
              >
                <div className="help-section__group">{s.group}</div>
                <h3 tabIndex={-1}>{s.title}</h3>
                {s.body}
              </section>
            ))}
          </div>
        </div>
      </div>
    </dialog>
  );
}
