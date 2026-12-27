// Tema = poucas escolhas da pessoa; o resto das cores de tokens.css é calculado aqui.

/** Força do gradiente do fundo (--glow-k). "off" só existe na preferência antiga. */
export type Gradient = "off" | "soft" | "medium" | "strong";
const GRADIENT_K = { soft: 0.6, medium: 0.8, strong: 1 };

export type Theme = {
  id: string; name: string;
  bg: string; text: string; accent: string;
  back: "gradient" | "image" | "none";
  /** cores dos cantos do gradiente e a força dele */
  c1: string; c2: string; glow: "soft" | "medium" | "strong";
  /** caminho da imagem de fundo; "" = ainda não escolhida */
  img: string; blur: number; dim: number;
  /** transparência dos painéis, 0 a 80 */
  clear: number;
  font: string; size: "small" | "normal" | "large"; corners: "square" | "soft" | "round";
};
export type Mode = "system" | "light" | "dark";
export type Side = "light" | "dark";
/** O que fica salvo: o modo, o tema de cada lado e os temas da pessoa. */
export type Themes = { mode: Mode; light: string; dark: string; own: Theme[] };

const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const hex = (c: number[]) => `#${c.map((x) => Math.round(x).toString(16).padStart(2, "0")).join("").toUpperCase()}`;
export const mix = (a: string, b: string, k: number) => { const y = rgb(b); return hex(rgb(a).map((v, i) => v + (y[i] - v) * k)); };
export const alpha = (h: string, a: number) => `rgba(${rgb(h).join(", ")}, ${a})`;
const lum = (h: string) => {
  const [r, g, b] = rgb(h).map((v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
/** Contraste WCAG entre duas cores, de 1 a 21. */
export const contrast = (a: string, b: string) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
export const sideOf = (t: Pick<Theme, "bg">): Side => (lum(t.bg) < 0.18 ? "dark" : "light");
/** Clareia ou escurece `c` até ler sobre `bg` com o contraste pedido. */
function readable(c: string, bg: string, min: number) {
  const to = lum(bg) < 0.18 ? "#FFFFFF" : "#000000";
  for (let k = 0; k < 1; k += 0.04) { const m = mix(c, to, k); if (contrast(m, bg) >= min) return m; }
  return to;
}
/** O mesmo tema com texto e destaque legíveis: "Ajustar para mim", e as cores do editor e das Configurações, onde se conserta um tema ruim. */
export const legible = (t: Theme): Theme => ({ ...t, text: readable(t.text, t.bg, 7), accent: readable(t.accent, t.bg, 3) });
export const problemOf = (t: Theme): string | null =>
  contrast(t.text, t.bg) < 4.5 ? "O texto quase não aparece no fundo." : contrast(t.accent, t.bg) < 3 ? "O destaque quase não aparece no fundo." : null;

const SIZE = { small: -1, normal: 0, large: 2 };
const RADIUS = { square: [2, 3, 4], soft: [6, 10, 14], round: [10, 16, 22] };

/** Os tokens de tokens.css que o tema controla. */
export function varsOf(t: Theme): Record<string, string> {
  const d = sideOf(t) === "dark";
  const m = (dark: number, light: number) => mix(t.bg, t.text, d ? dark : light);
  const px = (n: number) => `${n + SIZE[t.size]}px`;
  const [row, panel, dialog] = RADIUS[t.corners];
  return {
    "--bg": t.bg, "--text": t.text, "--accent": t.accent,
    "--panel": d ? mix(t.bg, t.text, 0.03) : mix(t.bg, "#FFFFFF", 0.85),
    "--sidebar": m(0.02, 0.02), "--hover": m(0.09, 0.045), "--line": m(0.105, 0.1), "--line-strong": m(0.17, 0.18),
    "--text-2": m(0.68, 0.74), "--text-3": m(0.52, 0.6),
    "--accent-text": contrast("#FFFFFF", t.accent) >= 3 ? "#FFFFFF" : "#14121A",
    "--accent-soft": alpha(t.accent, d ? 0.16 : 0.1), "--accent-line": alpha(t.accent, 0.55),
    "--danger": d ? "#F0705F" : "#C8402F", "--danger-soft": d ? "rgba(240, 112, 95, .12)" : "rgba(200, 64, 47, .09)", "--ok": d ? "#4CC38A" : "#1F9460",
    "--scrim": d ? "rgba(6, 4, 12, .55)" : "rgba(30, 20, 50, .22)",
    "--shadow-dialog": `0 24px 64px rgba(0, 0, 0, ${d ? 0.5 : 0.18}), 0 0 0 1px var(--line-strong)`,
    "--bg-c1": t.c1, "--bg-c2": t.c2, "--glow-k": String(t.back === "gradient" ? GRADIENT_K[t.glow] : 0),
    "--glow-1": alpha(t.c1, d ? 0.55 : 0.3), "--glow-2": alpha(t.c2, d ? 0.32 : 0.24),
    "--glass": String((100 - t.clear) / 100),
    "--font-ui": `"${t.font}", "Geist", "Segoe UI Variable", "Segoe UI", system-ui, sans-serif`,
    "--text-xs": px(11), "--text-mono": px(12), "--text-sm": px(13), "--text-md": px(15), "--text-lg": px(20),
    "--r-row": `${row}px`, "--r-panel": `${panel}px`, "--r-dialog": `${dialog}px`,
  };
}

const BASE = { back: "gradient", glow: "soft", clear: 48, font: "Geist", size: "normal", corners: "soft", blur: 8, dim: 45, img: "" } as const;
const T = (id: string, name: string, bg: string, text: string, accent: string, c1: string, c2: string, more?: Partial<Theme>): Theme => ({ ...BASE, id, name, bg, text, accent, c1, c2, ...more });
export const READY: Theme[] = [
  T("jupter", "Jupter", "#0F0D15", "#ECEAF2", "#8B5CF6", "#7C3AED", "#06B6D4"),
  T("meia-noite", "Meia-noite", "#0A1020", "#E4EAF6", "#5B9BF8", "#1D4ED8", "#0891B2"),
  T("grafite", "Grafite", "#17181A", "#E8E8E6", "#D6A24A", "#57534E", "#3F4652", { glow: "medium" }),
  T("preto", "Preto puro", "#000000", "#EDEDED", "#A1A1AA", "#3F3F46", "#27272A", { back: "none", clear: 0 }),
  T("floresta", "Floresta", "#0C1512", "#E3EEE7", "#4DB887", "#0F766E", "#4D7C0F"),
  T("jupter-claro", "Jupter claro", "#F7F6FB", "#1B1824", "#7C3AED", "#7C3AED", "#06B6D4", { clear: 42 }),
  T("papel", "Papel", "#F8F4EA", "#2B2419", "#B4531A", "#E0A458", "#C9736B", { clear: 42 }),
  T("nevoa", "Névoa", "#F1F5F8", "#17212B", "#1F6FB2", "#7DB4DC", "#9AD1C4", { clear: 42 }),
];
const FIRST: Record<Side, string> = { dark: "jupter", light: "jupter-claro" };
export const isReady = (id: string) => READY.some((t) => t.id === id);
export const allThemes = (s: Themes) => [...READY, ...s.own];
/** O tema escolhido para esse lado; o do Jupter se o salvo não existe mais. */
export const themeFor = (s: Themes, side: Side) => allThemes(s).find((t) => t.id === s[side] && sideOf(t) === side) ?? READY.find((t) => t.id === FIRST[side])!;

const freeName = (s: Themes, name: string, id?: string) => {
  const base = name.trim() || "Meu tema";
  let n = base;
  for (let i = 2; allThemes(s).some((t) => t.name === n && t.id !== id); i++) n = `${base} (${i})`;
  return n;
};
/** Cópia editável com id e nome livres. */
export const copyOf = (s: Themes, t: Theme, name = t.name): Theme => ({ ...t, id: crypto.randomUUID(), name: freeName(s, name) });
/** Escolhe o tema para o lado dele; fora do modo Sistema, o app vai para esse lado. */
export const choose = (s: Themes, t: Theme): Themes => ({ ...s, mode: s.mode === "system" ? "system" : sideOf(t), [sideOf(t)]: t.id });
/** Guarda (novo ou editado) e passa a usar. */
export function saveTheme(s: Themes, t: Theme): Themes {
  const next = { ...t, name: freeName(s, t.name, t.id) };
  const own = s.own.some((x) => x.id === t.id) ? s.own.map((x) => (x.id === t.id ? next : x)) : [...s.own, next];
  return choose({ ...s, own }, next);
}
export const removeTheme = (s: Themes, id: string): Themes => ({ ...s, own: s.own.filter((t) => t.id !== id) });

/** Arquivo exportado: sem a imagem, que é um caminho desta máquina. */
export const toFile = ({ id: _id, img: _img, ...t }: Theme) => JSON.stringify({ jupterTema: 1, ...t }, null, 2);
/** Lê um arquivo de tema; null se não for um. Só passam campos conhecidos e valores válidos. */
export function fromFile(s: Themes, text: string): Theme | null {
  let j: Record<string, unknown>;
  try { j = JSON.parse(text); } catch { return null; }
  if (!j || typeof j !== "object" || !["bg", "text", "accent", "c1", "c2"].every((k) => /^#[0-9a-f]{6}$/i.test(String(j[k])))) return null;
  const one = <V extends string>(k: string, list: readonly V[], d: V) => (list.includes(j[k] as V) ? (j[k] as V) : d);
  const num = (k: string, max: number, d: number) => (typeof j[k] === "number" && Number.isFinite(j[k]) ? Math.min(max, Math.max(0, j[k] as number)) : d);
  const c = (k: string) => String(j[k]).toUpperCase();
  const t: Theme = {
    id: "", name: typeof j.name === "string" ? j.name.slice(0, 60) : "Tema importado", img: "",
    bg: c("bg"), text: c("text"), accent: c("accent"), c1: c("c1"), c2: c("c2"),
    back: one("back", ["gradient", "image", "none"], BASE.back), glow: one("glow", ["soft", "medium", "strong"], BASE.glow),
    size: one("size", ["small", "normal", "large"], BASE.size), corners: one("corners", ["square", "soft", "round"], BASE.corners),
    blur: num("blur", 40, BASE.blur), dim: num("dim", 90, BASE.dim), clear: num("clear", 80, BASE.clear),
    font: typeof j.font === "string" && /^[\p{L}\d][\p{L}\d \-]{0,59}$/u.test(j.font) ? j.font : BASE.font,
  };
  return copyOf(s, t);
}

/** Primeira vez com temas: mantém o modo e o gradiente que a pessoa tinha escolhido antes. */
export function fromOld(mode: Mode, gradient: Gradient, [c1, c2]: [string, string]): Themes {
  const base: Themes = { mode, ...FIRST, own: [] };
  const jup = READY[0];
  if (gradient === "soft" && c1.toUpperCase() === jup.c1 && c2.toUpperCase() === jup.c2) return base;
  const mine = (from: Theme, id: string): Theme => ({ ...from, id, name: `${from.name} com meu gradiente`, c1, c2, ...(gradient === "off" ? { back: "none" } : { glow: gradient }) });
  const own = [mine(jup, "meu-escuro"), mine(READY.find((t) => t.id === FIRST.light)!, "meu-claro")];
  return { ...base, own, dark: "meu-escuro", light: "meu-claro" };
}
