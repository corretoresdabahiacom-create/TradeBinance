import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Nenhuma configuração de dados simulados. Toda a origem de dados real
// vem do Worker (API/WebSocket), nunca hardcoded aqui.
export default defineConfig({
  plugins: [react()],
  // Carimbo da versão publicada (aparece no rodapé): serve para conferir se o deploy chegou.
  define: { __BUILD_ID__: JSON.stringify(new Date().toISOString().slice(0, 16).replace("T", " ") + " UTC") },
});
