/**
 * "Price bin" aqui é o tamanho do nível de preço usado para agregar volume
 * no Volume Profile — NÃO deve ser confundido com o tick size mínimo de
 * ordem imposto pela própria Binance (que é uma regra de exchange, não de
 * visualização). O price bin é uma escolha nossa de agregação e pode ser
 * ajustado sem qualquer relação com as regras de order book da Binance.
 *
 * Mudar o price bin exige recalcular o perfil inteiro do zero — os níveis
 * de um bin size não podem ser mesclados/reagrupados a partir de níveis
 * calculados com outro bin size, pois a agregação já é uma perda de
 * granularidade irreversível.
 */
export const DEFAULT_PRICE_BIN_BY_SYMBOL: Record<string, number> = {
  BTCUSDT: 1, // níveis de US$ 1
  ETHUSDT: 0.1, // níveis de US$ 0.10 (ETHUSDT entra em etapa posterior)
};

export const DEFAULT_VALUE_AREA_PERCENT = 0.7;

/** Volume total mínimo abaixo do qual o perfil é marcado como insuficiente. */
export const DEFAULT_MIN_TOTAL_VOLUME = 0;

export function getDefaultPriceBin(symbol: string): number {
  return DEFAULT_PRICE_BIN_BY_SYMBOL[symbol.toUpperCase()] ?? 1;
}
