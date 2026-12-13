export type Line = { op: " " | "-" | "+"; text: string } | { op: "…"; text: string; n: number };

/** Diff por linhas (LCS). null = grande demais para comparar na tela. */
// shortcut: LCS é O(n·m) na parte que difere; trocar por Myers se arquivos grandes forem comuns.
export function diffLines(a: string, b: string, max = 4_000_000): Line[] | null {
  const A = a.split(/\r?\n/), B = b.split(/\r?\n/);
  let s = 0;
  while (s < A.length && s < B.length && A[s] === B[s]) s++;
  let e = 0;
  while (e < A.length - s && e < B.length - s && A[A.length - 1 - e] === B[B.length - 1 - e]) e++;
  const x = A.slice(s, A.length - e), y = B.slice(s, B.length - e);
  const n = x.length, m = y.length;
  if (n * m > max) return null;
  const L = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = x[i] === y[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const mid: Line[] = [];
  let i = 0, j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && x[i] === y[j]) { mid.push({ op: " ", text: x[i] }); i++; j++; }
    else if (i < n && (j === m || L[i + 1][j] >= L[i][j + 1])) mid.push({ op: "-", text: x[i++] });
    else mid.push({ op: "+", text: y[j++] });
  }
  const same = (t: string): Line => ({ op: " ", text: t });
  return [...A.slice(0, s).map(same), ...mid, ...A.slice(A.length - e).map(same)];
}

/** Troca trechos iguais longos por "… N linhas iguais", deixando `ctx` linhas em volta das mudanças. */
export function collapse(lines: Line[], ctx = 3): Line[] {
  const keep = lines.map(() => false);
  lines.forEach((l, k) => { if (l.op !== " ") for (let d = -ctx; d <= ctx; d++) if (lines[k + d]) keep[k + d] = true; });
  const out: Line[] = [];
  for (let k = 0; k < lines.length;) {
    if (keep[k]) { out.push(lines[k++]); continue; }
    let n = 0;
    while (k < lines.length && !keep[k]) { n++; k++; }
    out.push({ op: "…", text: `${n} ${n === 1 ? "linha igual" : "linhas iguais"}`, n });
  }
  return out;
}
