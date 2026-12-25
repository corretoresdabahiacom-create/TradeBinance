import { useState } from "react";
import { BINANCE_REST } from "../lib/binance-live";
import { MAX_SYMBOLS } from "../types/bot-settings";

const coin = (s: string) => s.replace(/USDT$/, "");

/** Moedas que o robô opera, com incluir e tirar. A lista de sugestões vem da Binance; quem confirma se dá para operar é o robô. */
export function SymbolPicker({ value, onChange, changed }: { value: string[]; onChange: (next: string[]) => void; changed: boolean }) {
  const [text, setText] = useState("");
  const [options, setOptions] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function loadOptions() {
    if (options) return;
    try {
      const r = await fetch(`${BINANCE_REST}/fapi/v1/exchangeInfo`, { signal: AbortSignal.timeout(15_000) });
      const info = (await r.json()) as { symbols: Array<{ symbol: string; status: string; contractType: string; quoteAsset: string }> };
      setOptions(info.symbols.filter((s) => s.status === "TRADING" && s.quoteAsset === "USDT" && s.contractType.endsWith("PERPETUAL")).map((s) => s.symbol).sort());
    } catch {
      /* sem a lista ainda dá para digitar; o robô recusa moeda que não existe */
    }
  }

  function add() {
    const typed = text.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
    const symbol = typed.endsWith("USDT") ? typed : `${typed}USDT`;
    const problem = !/^[A-Z0-9]{2,16}USDT$/.test(symbol)
      ? "Digite o código da moeda, por exemplo SOL."
      : value.includes(symbol)
        ? `${coin(symbol)} já está na lista.`
        : value.length >= MAX_SYMBOLS
          ? `No máximo ${MAX_SYMBOLS} moedas. Tire uma antes.`
          : options && !options.includes(symbol)
            ? `A Binance Futures não negocia ${symbol}.`
            : null;
    setError(problem);
    if (problem) return;
    onChange([...value, symbol]);
    setText("");
  }

  return (
    <div role="group" aria-label="Moedas que o robô opera" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <strong style={{ fontSize: 13 }}>Moedas que o robô opera</strong>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
        {value.map((s) => (
          <button key={s} type="button" className="chip-toggle" aria-label={`Tirar ${coin(s)}`} title={value.length > 1 ? `Tirar ${coin(s)}` : "Precisa ficar ao menos uma moeda"} disabled={value.length <= 1} onClick={() => onChange(value.filter((x) => x !== s))} style={{ borderColor: "var(--accent)", fontWeight: 700 }}>
            {coin(s)} {value.length > 1 && <span aria-hidden>✕</span>}
          </button>
        ))}
        {value.length === 0 && <span style={{ fontSize: 12, color: "var(--text-muted)" }}>Esperando o robô informar.</span>}
      </div>
      <form
        style={{ display: "flex", gap: 6 }}
        onSubmit={(e) => {
          e.preventDefault();
          add();
        }}
      >
        <input className="field-input" list="moedas-binance" aria-label="Moeda para incluir" placeholder="Ex.: SOL" value={text} onFocus={() => void loadOptions()} onChange={(e) => setText(e.target.value)} style={{ flex: 1, minWidth: 0 }} />
        <datalist id="moedas-binance">{(options ?? []).map((s) => <option key={s} value={s} />)}</datalist>
        <button type="submit" className="btn">Incluir</button>
      </form>
      {error && <div role="alert" className="field-error">{error}</div>}
      {changed && !error && <span role="status" style={{ fontSize: 12, color: "var(--accent)" }}>Lista alterada. Falta clicar em Salvar alterações.</span>}
    </div>
  );
}
