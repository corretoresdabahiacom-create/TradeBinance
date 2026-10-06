export interface GlossaryEntry {
  term: string;
  definition: string;
}

export const glossary: Record<string, GlossaryEntry> = {
  poc: {
    term: "POC",
    definition:
      "Point of Control: o nível de preço com maior volume negociado no período analisado.",
  },
  vah: {
    term: "VAH",
    definition:
      "Value Area High: limite superior da faixa de preço que concentra ~70% do volume negociado.",
  },
  val: {
    term: "VAL",
    definition:
      "Value Area Low: limite inferior da faixa de preço que concentra ~70% do volume negociado.",
  },
  delta: {
    term: "Delta",
    definition: "Volume comprador agressivo menos volume vendedor agressivo, no período do candle.",
  },
  cumulativeDelta: {
    term: "Cumulative Delta",
    definition: "Soma acumulada do Delta ao longo do tempo, com reset configurável por sessão/dia.",
  },
  imbalance: {
    term: "Imbalance",
    definition:
      "Desequilíbrio entre volume comprador e vendedor agressivo em um nível de preço, acima de uma razão configurada. Não é, por si só, um sinal de compra ou venda.",
  },
  absorption: {
    term: "Absorption",
    definition:
      "Hipótese: agressão elevada de um lado (compra ou venda) sem deslocamento de preço correspondente, sugerindo que o lado oposto pode estar absorvendo essa agressão. Não é confirmação de reversão.",
  },
  exhaustion: {
    term: "Exhaustion",
    definition:
      "Hipótese: um movimento direcional com volume/delta extremo cujo deslocamento de preço está encolhendo candle a candle — possível perda de momentum. Não é confirmação de reversão.",
  },
  hvn: {
    term: "HVN",
    definition: "High Volume Node: nível de preço que é um pico local de volume no perfil.",
  },
  lvn: {
    term: "LVN",
    definition: "Low Volume Node: nível de preço que é um vale local de volume no perfil.",
  },
  bos: {
    term: "BOS",
    definition: "Break of Structure: confirmação de continuação da direção vigente da estrutura de mercado.",
  },
  choch: {
    term: "CHOCH",
    definition:
      "Change of Character: o primeiro sinal mensurável de que a estrutura de mercado pode estar mudando de direção.",
  },
  confluenceScore: {
    term: "Confluence Score",
    definition:
      "Nota de −10 a +10 que combina, com pesos fixos, fatores medidos (estrutura, delta, imbalance etc.) no último minuto fechado. NÃO é chance de acerto nem taxa histórica — essas só existem após backtesting com amostra documentada.",
  },
};
