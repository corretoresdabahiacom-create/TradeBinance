import { useTheme } from "../hooks/useTheme";

/** Alterna entre o modo escuro (padrão) e o modo claro. A escolha fica guardada neste navegador. */
export function ThemeToggle() {
  const { theme, toggle } = useTheme();
  const light = theme === "light";
  return (
    <button type="button" className="btn" onClick={toggle} aria-pressed={light} title={light ? "Voltar ao modo escuro" : "Usar o modo claro"} style={{ minHeight: 34 }}>
      {light ? "☾ Modo escuro" : "☀ Modo claro"}
    </button>
  );
}
