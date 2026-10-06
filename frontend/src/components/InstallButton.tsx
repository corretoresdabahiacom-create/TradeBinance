import { useState } from "react";
import { useInstallPrompt } from "../hooks/useInstallPrompt";

/** "Instalar app": ícone na área de trabalho (computador) ou na tela inicial (celular). */
export function InstallButton() {
  const { canInstall, showIosHint, install } = useInstallPrompt();
  const [hint, setHint] = useState(false);
  if (!canInstall && !showIosHint) return null;
  return (
    <span style={{ display: "inline-flex", flexDirection: "column", alignItems: "flex-end", gap: 4 }}>
      <button type="button" className="btn" onClick={() => (canInstall ? void install() : setHint((h) => !h))}>
        Instalar app
      </button>
      {hint && (
        <span style={{ fontSize: 11, color: "var(--text-muted)", maxWidth: 240, textAlign: "right" }}>
          No iPhone/iPad: toque em Compartilhar e depois em “Adicionar à Tela de Início”.
        </span>
      )}
    </span>
  );
}
