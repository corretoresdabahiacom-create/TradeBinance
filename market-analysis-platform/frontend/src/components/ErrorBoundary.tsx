import { Component, type ErrorInfo, type ReactNode } from "react";

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  error: Error | null;
}

/**
 * Sem isto, um erro de renderização em qualquer componente derruba a
 * árvore inteira do React e deixa uma tela em branco — o usuário não vê
 * nada, só o console mostra algo. Isso viola o espírito do projeto: a
 * interface deve sempre explicar o que aconteceu, nunca falhar em
 * silêncio (ver Etapa 12: "console do navegador limpo" pressupõe que
 * erros inesperados também apareçam de forma visível e tratada na UI).
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("Erro não tratado na interface:", error, info.componentStack);
  }

  render() {
    if (this.state.error) {
      return (
        <div
          style={{
            padding: 24,
            fontFamily: "var(--font-body, system-ui, sans-serif)",
            color: "var(--text, #e6e9ed)",
            background: "var(--bg, #0b0e11)",
            minHeight: "100%",
          }}
        >
          <h1 style={{ fontSize: 16, marginBottom: 8 }}>Algo quebrou na interface</h1>
          <p style={{ color: "var(--text-muted, #7c8797)", fontSize: 13, maxWidth: 480 }}>
            Um componente falhou ao renderizar. Isto não afeta a conexão com a Binance nem os
            dados já recebidos pelo gateway — recarregue a página para tentar novamente. Se o
            problema persistir, verifique o console do navegador para o erro técnico completo.
          </p>
        </div>
      );
    }
    return this.props.children;
  }
}
