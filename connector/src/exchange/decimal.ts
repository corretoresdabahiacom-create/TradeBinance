/**
 * Aritmética decimal exata para preço e quantidade de ordem.
 *
 * Por que não usar `number`: a Binance rejeita qualquer quantidade fora do
 * múltiplo de `stepSize` e qualquer preço fora do múltiplo de `tickSize`.
 * Com float, `0.1 * 3` vira `0.30000000000000004` e a ordem é recusada
 * (erro -1111 "Precision is over the maximum defined for this asset") — um
 * bug clássico listado no changelog de vários bots (ex.: yasinkuyu, #159).
 * Aqui tudo é feito com BigInt sobre uma escala decimal fixa.
 *
 * Arredondamento para BAIXO por padrão (mesma decisão do chrisleekr/
 * binance-trading-bot, packages/money/src/quantize.ts): nunca arredondar
 * quantidade para cima, porque isso aumentaria o risco além do calculado.
 */

function decimalsOf(text: string): number {
  const dot = text.indexOf(".");
  if (dot === -1) return 0;
  // remove zeros à direita: "0.0010" tem 3 casas significativas
  const frac = text.slice(dot + 1).replace(/0+$/, "");
  return frac.length;
}

/** Expande notação científica ("1.5e-7" → "0.00000015", "2e3" → "2000") sem passar por float. */
function expandExponent(text: string): string {
  const m = /^(-?)(\d*)(?:\.(\d*))?[eE]([+-]?\d+)$/.exec(text);
  if (!m) return text;
  const [, sign, intPart, fracPart = "", expText] = m;
  const exp = Number(expText);
  const digits = (intPart || "0") + fracPart;
  const pointPos = (intPart || "0").length + exp;
  let out: string;
  if (pointPos <= 0) out = `0.${"0".repeat(-pointPos)}${digits}`;
  else if (pointPos >= digits.length) out = digits + "0".repeat(pointPos - digits.length);
  else out = `${digits.slice(0, pointPos)}.${digits.slice(pointPos)}`;
  out = out.replace(/^0+(?=\d)/, "");
  return `${sign}${out}`;
}

function toPlainString(value: number | string): string {
  if (typeof value === "string") return expandExponent(value.trim());
  if (!Number.isFinite(value)) throw new Error(`Valor não finito: ${value}`);
  // String(v) dá a representação decimal MAIS CURTA que identifica o float
  // (64000.7 → "64000.7"). NÃO usar toFixed(12): ele expõe o erro binário
  // (64000.7 → "64000.699999999997") e o arredondamento para baixo erra
  // um passo inteiro — bug real encontrado na revisão independente.
  return expandExponent(String(value));
}

function toScaled(text: string, scale: number): bigint {
  const negative = text.startsWith("-");
  const clean = negative ? text.slice(1) : text;
  const [intPart, fracPart = ""] = clean.split(".");
  if (!/^\d*$/.test(intPart) || !/^\d*$/.test(fracPart)) {
    throw new Error(`Número decimal inválido: "${text}"`);
  }
  const frac = (fracPart + "0".repeat(scale)).slice(0, scale);
  const scaled = BigInt((intPart || "0") + frac);
  return negative ? -scaled : scaled;
}

function fromScaled(value: bigint, scale: number): string {
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const digits = abs.toString().padStart(scale + 1, "0");
  const intPart = digits.slice(0, digits.length - scale);
  const fracPart = scale > 0 ? digits.slice(digits.length - scale) : "";
  const trimmed = fracPart.replace(/0+$/, "");
  const out = trimmed ? `${intPart}.${trimmed}` : intPart;
  return negative && out !== "0" ? `-${out}` : out;
}

function scaleFor(value: string, step: string): number {
  // Escala suficiente para representar valor E passo exatamente (o valor
  // é truncado nessa escala; usamos 12 casas extras de folga).
  return Math.max(decimalsOf(step), Math.min(decimalsOf(value), 18));
}

/** Arredonda para baixo ao múltiplo mais próximo de `step`. Retorna string exata. */
export function floorToStep(value: number | string, step: string): string {
  const v = toPlainString(value);
  const scale = scaleFor(v, step);
  const sv = toScaled(v, scale);
  const ss = toScaled(step, scale);
  if (ss <= 0n) throw new Error(`step deve ser positivo, recebido: ${step}`);
  // divisão de BigInt trunca em direção a zero; para negativos ajustamos.
  let q = sv / ss;
  if (sv < 0n && q * ss !== sv) q -= 1n;
  return fromScaled(q * ss, scale);
}

/** Arredonda para cima ao múltiplo mais próximo de `step`. */
export function ceilToStep(value: number | string, step: string): string {
  const v = toPlainString(value);
  const scale = scaleFor(v, step);
  const sv = toScaled(v, scale);
  const ss = toScaled(step, scale);
  if (ss <= 0n) throw new Error(`step deve ser positivo, recebido: ${step}`);
  let q = sv / ss;
  if (sv > 0n && q * ss !== sv) q += 1n;
  return fromScaled(q * ss, scale);
}

/** Compara dois decimais em string: -1, 0 ou 1. */
export function compareDecimal(a: string, b: string): number {
  const scale = Math.max(decimalsOf(a), decimalsOf(b));
  const sa = toScaled(a, scale);
  const sb = toScaled(b, scale);
  return sa === sb ? 0 : sa < sb ? -1 : 1;
}

/** Multiplica dois decimais em string, exatamente. */
export function multiplyDecimal(a: string, b: string): string {
  const da = decimalsOf(a);
  const db = decimalsOf(b);
  return fromScaled(toScaled(a, da) * toScaled(b, db), da + db);
}
