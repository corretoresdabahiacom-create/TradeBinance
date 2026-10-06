import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Nenhuma configuração de dados simulados. Toda a origem de dados real
// vem do Worker (API/WebSocket), nunca hardcoded aqui.
export default defineConfig({
  plugins: [react()],
});
