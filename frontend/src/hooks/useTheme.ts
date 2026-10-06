import { useCallback, useEffect, useState } from "react";

export type Theme = "dark" | "light";
const KEY = "tb-theme";
const COLORS: Record<Theme, string> = { dark: "#0b0e11", light: "#f3f5f8" };

function stored(): Theme {
  try {
    return localStorage.getItem(KEY) === "light" ? "light" : "dark";
  } catch {
    return "dark"; // sem armazenamento (janela privada etc.): padrão escuro
  }
}

/** Aplica o tema no <html> (variáveis de cor em tokens.css) e na cor da barra do navegador. */
export function applyTheme(t: Theme): void {
  const root = document.documentElement;
  if (t === "light") root.setAttribute("data-theme", "light");
  else root.removeAttribute("data-theme");
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", COLORS[t]);
}

export function useTheme() {
  const [theme, setTheme] = useState<Theme>(stored);
  useEffect(() => applyTheme(theme), [theme]);
  const toggle = useCallback(() => {
    setTheme((cur) => {
      const next: Theme = cur === "dark" ? "light" : "dark";
      try {
        localStorage.setItem(KEY, next);
      } catch {
        /* sem armazenamento: vale só nesta sessão */
      }
      return next;
    });
  }, []);
  return { theme, toggle };
}
