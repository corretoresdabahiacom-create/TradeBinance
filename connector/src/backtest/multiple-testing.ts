/**
 * Correção para MÚLTIPLOS TESTES. Testar muitas combinações e ficar com as melhores fabrica "vencedoras" por sorte;
 * Benjamini-Hochberg limita a proporção esperada de falsas aprovadas entre as aprovadas (10%).
 * Cópia no painel: frontend/src/lib/multiple-testing.ts (mantenha as duas iguais).
 */
export const FDR = 0.1;

/** P(T ≥ t) da t de Student: chance de ver uma média tão boa assim se a vantagem real fosse zero. */
export function studentTail(t: number, df: number): number {
  if (!(df >= 1) || Number.isNaN(t)) return 1;
  if (t < 0) return 1 - studentTail(-t, df);
  // Com x = √df·tan θ a densidade vira cos^(df−1) θ, integrável por Simpson sem função gama.
  const area = (a: number, b: number) => {
    const n = 2000;
    const h = (b - a) / n;
    let s = 0;
    for (let i = 0; i <= n; i++) s += (i === 0 || i === n ? 1 : i % 2 ? 4 : 2) * Math.max(0, Math.cos(a + i * h)) ** (df - 1);
    return (s * h) / 3;
  };
  const half = Math.PI / 2;
  return area(Math.atan(t / Math.sqrt(df)), half) / (2 * area(0, half));
}

/** p-valor unilateral de "a média é maior que zero". */
export function meanPValue(mean: number, sd: number | null, n: number): number {
  if (n < 2 || sd === null) return 1;
  if (sd === 0) return mean > 0 ? 0 : 1;
  return studentTail(mean / (sd / Math.sqrt(n)), n - 1);
}

/** Benjamini-Hochberg: para cada p-valor, se ele passa com a taxa de falsas descobertas limitada a `q`. */
export function benjaminiHochberg(ps: number[], q = FDR): boolean[] {
  const order = ps.map((p, i) => ({ p, i })).sort((a, b) => a.p - b.p);
  let last = -1;
  order.forEach((x, k) => {
    if (x.p <= (q * (k + 1)) / ps.length) last = k;
  });
  const ok = new Array<boolean>(ps.length).fill(false);
  for (let k = 0; k <= last; k++) ok[order[k].i] = true;
  return ok;
}
