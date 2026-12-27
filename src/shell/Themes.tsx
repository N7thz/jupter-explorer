// Temas: galeria nas Configurações, editor no lugar da prévia e a aplicação das cores na janela.
import { type CSSProperties, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { Dialog, DialogBackdrop, DialogContent, DialogTitle } from "@ui-sdk/react/dialog";
import { Menu, MenuContent, MenuItem, MenuItemIcon, MenuTrigger } from "@ui-sdk/react/menu";
import { Copy, Download, MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import { assetUrl } from "../api/preview";
import { pickImage, saveThemeFile } from "../api/theme";
import { Seg } from "./controls";
import { splitName } from "./format";
import { Scroll } from "./Scroll";
import { load, save, usePref } from "./store";
import { allThemes, alpha, choose, copyOf, fromFile, fromOld, isReady, legible, type Mode, problemOf, removeTheme, saveTheme, type Side, sideOf, type Theme, themeFor, type Themes, toFile, varsOf } from "./theme";
import "./themes.css";

const MODES: [Mode, string][] = [["system", "Sistema"], ["light", "Claro"], ["dark", "Escuro"]];
const PAIRS: [string, string, string][] = [
  ["Roxo e ciano", "#7C3AED", "#06B6D4"], ["Azul e violeta", "#2563EB", "#A855F7"], ["Rosa e laranja", "#EC4899", "#F97316"],
  ["Verde e azul", "#10B981", "#3B82F6"], ["Âmbar e vermelho", "#F59E0B", "#EF4444"],
];
const FONTS = ["Geist", "Segoe UI", "Calibri", "Verdana", "Trebuchet MS", "Georgia", "Consolas"];
const I = { size: 16, strokeWidth: 1.5, "aria-hidden": true } as const;

const INITIAL = fromOld(load("theme", "system"), load("gradient", "soft"), load("gradColors", ["#7C3AED", "#06B6D4"]));
export const useThemes = () => usePref<Themes>("themes", INITIAL);

/** Um comando do Ctrl+K por tema do modo em uso. */
export function useThemeCommands() {
  const [s, setS] = useThemes();
  const win = useWindowsSide();
  const side = s.mode === "system" ? win : s.mode;
  const now = themeFor(s, side).id;
  return allThemes(s).filter((t) => sideOf(t) === side).map((t) => ({ id: `theme-${t.id}`, label: `Tema: ${t.name}`, keywords: "tema cores aparência trocar", hint: t.id === now ? "em uso" : undefined, run: () => setS((x) => choose(x, t)) }));
}

const light = matchMedia("(prefers-color-scheme: light)");
const useWindowsSide = (): Side => useSyncExternalStore((f) => { light.addEventListener("change", f); return () => light.removeEventListener("change", f); }, () => (light.matches ? "light" : "dark"));

/** Imagem de fundo: a URL quando já carregou; `gone` se o arquivo sumiu ou não abre. */
function useImage(path: string): { url?: string; gone?: boolean } {
  const [r, setR] = useState<{ path: string; url?: string; gone?: boolean }>({ path: "" });
  useEffect(() => {
    if (!path) return;
    let alive = true;
    assetUrl(path)
      .then(async (url) => { const i = new Image(); i.src = url; await i.decode(); if (alive) setR({ path, url }); })
      .catch(() => { if (alive) setR({ path, gone: true }); });
    return () => { alive = false; };
  }, [path]);
  return r.path === path ? r : {};
}
/** Sem a imagem na mão (carregando, sumiu, não escolhida), vale o gradiente do tema. */
const shown = (t: Theme, url?: string): Theme => (t.back === "image" && !url ? { ...t, back: "gradient" } : t);

/** Aplica o tema em uso (ou o que está sendo editado) na janela inteira e desenha a imagem de fundo. */
export function ThemeBackdrop({ edit }: { edit: Theme | null }) {
  const [s] = useThemes();
  const win = useWindowsSide();
  const t = edit ?? themeFor(s, s.mode === "system" ? win : s.mode);
  const { url } = useImage(t.back === "image" ? t.img : "");
  useLayoutEffect(() => {
    const root = document.documentElement;
    const now = shown(t, url);
    for (const [k, v] of Object.entries(varsOf(now))) root.style.setProperty(k, v);
    root.dataset.theme = root.style.colorScheme = sideOf(t);
    root.dataset.back = now.back;
  }, [t, url]);
  // cores da tela de carregamento (public/boot.js), que aparece antes deste código existir
  useEffect(() => {
    const boot = (side: Side) => { const v = varsOf(shown(themeFor(s, side))); return ["--bg", "--text", "--text-3", "--line", "--bg-c1", "--bg-c2", "--glow-1", "--glow-2", "--glow-k"].map((k) => [k, v[k]]); };
    save("boot", { mode: s.mode, light: boot("light"), dark: boot("dark") });
  }, [s]);
  if (t.back !== "image" || !url) return null;
  return <div className="backdrop" aria-hidden><i style={{ backgroundImage: `url("${url}")`, filter: `blur(${t.blur}px)` }} /><b style={{ opacity: t.dim / 100 }} /></div>;
}

const legibleStyle = (t: Theme) => ({ ...varsOf(legible(t)), colorScheme: sideOf(t) }) as CSSProperties;

/** Cores legíveis do tema em uso, para as Configurações e o editor nunca ficarem ilegíveis. */
export function useLegible(): CSSProperties {
  const [s] = useThemes();
  const win = useWindowsSide();
  return legibleStyle(themeFor(s, s.mode === "system" ? win : s.mode));
}

const NameCut = ({ name }: { name: string }) => { const [a, b] = splitName(name); return <span className="nm"><span className="a">{a}</span>{b && <span className="b">{b}</span>}</span>; };

/** A janela em miniatura com as cores do tema. */
function Mini({ t: theme }: { t: Theme }) {
  const { url } = useImage(theme.back === "image" ? theme.img : "");
  const t = shown(theme, url), v = varsOf(t), k = Number(v["--glow-k"]);
  const bar = (left: number, top: number, width: number, background: string) => <i style={{ left: `${left}%`, top: `${top}%`, width: `${width}%`, background }} />;
  const background = t.back === "image" ? `linear-gradient(${alpha(t.bg, t.dim / 100)}, ${alpha(t.bg, t.dim / 100)}), url("${url}") center / cover`
    : `radial-gradient(70% 80% at 0 0, ${alpha(t.c1, 0.6 * k)}, transparent), radial-gradient(70% 80% at 100% 100%, ${alpha(t.c2, 0.45 * k)}, transparent), ${t.bg}`;
  return (
    <span className="th-mini" style={{ background }} aria-hidden>
      <i className="th-side" style={{ background: alpha(v["--sidebar"], 0.6) }} />
      {bar(5, 16, 15, v["--text-3"])}{bar(5, 32, 12, v["--text-3"])}
      <i className="th-sel" style={{ background: alpha(t.accent, 0.3) }} />
      {bar(35, 18, 38, v["--text-2"])}{bar(35, 40, 30, t.text)}{bar(35, 60, 44, v["--text-2"])}{bar(35, 78, 26, v["--text-2"])}
      <i className="th-dot" style={{ background: t.accent }} />
    </span>
  );
}

/** Seção Aparência das Configurações. `onEdit` abre o editor (e fecha as Configurações). */
export function ThemeSection({ onEdit }: { onEdit: (t: Theme) => void }) {
  const [s, setS] = useThemes();
  const win = useWindowsSide();
  const colors = useLegible();
  const file = useRef<HTMLInputElement>(null);
  const [msg, setMsg] = useState<{ text: string; bad?: boolean; undo?: Themes } | null>(null);
  const inUse = themeFor(s, s.mode === "system" ? win : s.mode);

  const importFile = async (f: File) => {
    const t = f.size < 65536 ? fromFile(s, await f.text().catch(() => "")) : null;
    if (!t) { setMsg({ bad: true, text: `“${f.name}” não é um tema do Jupter. Nada mudou.` }); return; }
    setS((x) => ({ ...x, own: [...x.own, t] }));
    setMsg({ text: `“${t.name}” importado.${t.back === "image" ? " A imagem de fundo não vem no arquivo: escolha uma em Editar." : ""}` });
  };
  const exportFile = (t: Theme) => saveThemeFile(t.name, toFile(t))
    .then((p) => { if (p) setMsg({ text: `Tema salvo em ${p}${t.back === "image" ? ", sem a imagem de fundo" : ""}.` }); })
    .catch((e) => setMsg({ bad: true, text: String(e) }));
  const remove = (t: Theme) => { setMsg({ text: `“${t.name}” apagado.`, undo: s }); setS((x) => removeTheme(x, t.id)); };

  const group = (side: Side, title: string) => (
    <>
      <h4 className="th-h">{title}</h4>
      <div className="th-cards" role="group" aria-label={title}>
        {allThemes(s).filter((t) => sideOf(t) === side).map((t) => {
          const on = themeFor(s, side).id === t.id;
          return (
            <div key={t.id} className={`th-card${on ? " on" : ""}`}>
              <button className="th-pick" aria-pressed={on} title={t.name} onClick={() => setS((x) => choose(x, t))}><Mini t={t} /><NameCut name={t.name} /></button>
              <Menu>
                <MenuTrigger className="ib th-more" aria-label={`Opções de ${t.name}`}><MoreHorizontal {...I} /></MenuTrigger>
                <MenuContent className="menu" style={colors}>
                  {isReady(t.id)
                    ? <MenuItem className="mi" onSelect={() => onEdit(copyOf(s, t))}><MenuItemIcon><Pencil {...I} /></MenuItemIcon>Personalizar uma cópia</MenuItem>
                    : <>
                      <MenuItem className="mi" onSelect={() => onEdit(t)}><MenuItemIcon><Pencil {...I} /></MenuItemIcon>Editar</MenuItem>
                      <MenuItem className="mi" onSelect={() => setS((x) => ({ ...x, own: [...x.own, copyOf(x, t)] }))}><MenuItemIcon><Copy {...I} /></MenuItemIcon>Duplicar</MenuItem>
                      <MenuItem className="mi" onSelect={() => exportFile(t)}><MenuItemIcon><Download {...I} /></MenuItemIcon>Exportar…</MenuItem>
                      <MenuItem className="mi" onSelect={() => remove(t)}><MenuItemIcon><Trash2 {...I} /></MenuItemIcon>Apagar</MenuItem>
                    </>}
                </MenuContent>
              </Menu>
            </div>
          );
        })}
      </div>
    </>
  );

  return (
    <section>
      <div className="set-row">
        <h3>Aparência</h3>
        <span className="th-acts">
          <button className="btn ghost" onClick={() => file.current?.click()}>Importar…</button>
          <button className="btn" onClick={() => onEdit(copyOf(s, inUse, "Meu tema"))}>Criar tema</button>
          <input ref={file} type="file" accept=".json" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) importFile(f); }} />
        </span>
      </div>
      <div className="set-row">
        <span className="set-l">Modo<small>Sistema troca junto com o claro ou escuro do Windows.</small></span>
        <Seg label="Modo" value={s.mode} options={MODES} onChange={(mode) => setS((x) => ({ ...x, mode }))} />
      </div>
      {msg && (
        <div className={`th-msg${msg.bad ? " bad" : ""}`} role={msg.bad ? "alert" : "status"}><span>{msg.text}</span>
          {msg.undo && <button className="btn" onClick={() => { setS(msg.undo!); setMsg(null); }}>Desfazer</button>}
          {!msg.undo && <button className="btn ghost" onClick={() => setMsg(null)}>Dispensar</button>}
        </div>
      )}
      {s.mode !== "light" && group("dark", s.mode === "system" ? "Quando o Windows está escuro" : "Temas escuros")}
      {s.mode !== "dark" && group("light", s.mode === "system" ? "Quando o Windows está claro" : "Temas claros")}
      {!s.own.length && <p className="set-note">Você ainda não tem temas seus. “Criar tema” começa pelo que está em uso.</p>}
    </section>
  );
}

/** A fonte existe no Windows? Compara a largura do texto com a das fontes genéricas. */
function hasFont(name: string) {
  if (name === "Geist") return true;
  const c = document.createElement("canvas").getContext("2d")!;
  const width = (font: string) => { c.font = `40px ${font}`; return c.measureText("mmmMMMwwwiiilll0123").width; };
  return ["monospace", "serif", "sans-serif"].some((g) => width(`"${name}", ${g}`) !== width(g));
}

/** Painel do editor, no lugar da prévia: a janela ao lado mostra o tema mudando. */
export function ThemeEditor({ t, onChange, onDone }: { t: Theme; onChange: (t: Theme) => void; onDone: () => void }) {
  const [s, setS] = useThemes();
  const [first] = useState(t);
  const [ask, setAsk] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const { gone } = useImage(t.back === "image" ? t.img : "");
  const put = (p: Partial<Theme>) => onChange({ ...t, ...p });
  const problem = problemOf(t);
  const colors = legibleStyle(t);
  const commit = () => { setS((x) => saveTheme(x, t)); onDone(); };
  const cancel = () => (JSON.stringify(t) === JSON.stringify(first) ? onDone() : setAsk(true));
  const image = () => { setErr(null); pickImage().then((img) => { if (img) onChange({ ...t, back: "image", img }); }).catch((e) => setErr(String(e))); };

  const range = (k: "blur" | "dim" | "clear", label: string, max: number, unit: string) => (
    <label className="th-range">{label}<input type="range" min={0} max={max} value={t[k]} onChange={(e) => put({ [k]: Number(e.target.value) })} /><output>{t[k]}{unit}</output></label>
  );
  return (
    <aside className="preview th-ed" style={colors} aria-label="Editor de tema"
      onKeyDown={(e) => { if (e.key === "Escape" && !ask) { e.preventDefault(); e.stopPropagation(); cancel(); } }}>
      <div className="th-top">
        <b>{s.own.some((x) => x.id === t.id) ? "Editar tema" : "Novo tema"}</b>
        <input className="field" autoFocus value={t.name} maxLength={60} aria-label="Nome do tema" onChange={(e) => put({ name: e.target.value })} />
      </div>
      <Scroll area="th-sa" className="th-body">
        <section>
          <h3>Cores</h3>
          <Color label="Fundo" hint="Claro ou escuro define o grupo" value={t.bg} onChange={(bg) => put({ bg })} />
          <Color label="Destaque" hint="Seleção, foco e botão principal" value={t.accent} onChange={(accent) => put({ accent })} />
          <Color label="Texto" hint="Base dos tons mais fracos" value={t.text} onChange={(text) => put({ text })} />
          {problem && <div className="th-msg bad" role="status"><span>{problem}</span><button className="btn" onClick={() => onChange(legible(t))}>Ajustar para mim</button></div>}
        </section>
        <section>
          <h3>Fundo da janela</h3>
          <Seg label="Fundo da janela" value={t.back} options={[["gradient", "Gradiente"], ["image", "Imagem"], ["none", "Liso"]]} onChange={(back) => put({ back })} />
          {t.back === "gradient" && <>
            <div className="set-row">
              <span className="th-pairs">{PAIRS.map(([name, c1, c2]) => <button key={name} aria-label={name} title={name} aria-pressed={t.c1 === c1 && t.c2 === c2} style={{ background: `linear-gradient(135deg, ${c1}, ${c2})` }} onClick={() => put({ c1, c2 })} />)}</span>
              <span className="th-pairs">
                <input type="color" aria-label="Cor do canto de cima" title="Cor do canto de cima" value={t.c1} onChange={(e) => put({ c1: e.target.value.toUpperCase() })} />
                <input type="color" aria-label="Cor do canto de baixo" title="Cor do canto de baixo" value={t.c2} onChange={(e) => put({ c2: e.target.value.toUpperCase() })} />
              </span>
            </div>
            <Seg label="Força do gradiente" value={t.glow} options={[["soft", "Suave"], ["medium", "Médio"], ["strong", "Forte"]]} onChange={(glow) => put({ glow })} />
          </>}
          {t.back === "image" && <>
            {gone && <div className="th-msg bad" role="alert"><span>Não deu para abrir {t.img}. Usando o gradiente.</span></div>}
            <button className="btn th-img" title={t.img} onClick={image}>{!t.img ? "Escolher imagem…" : gone ? "Escolher outra…" : "Trocar imagem…"}</button>
            {err && <p className="set-err" role="alert">{err}</p>}
            {t.img && !gone && <>{range("blur", "Desfoque", 40, " px")}{range("dim", "Cobrir com a cor", 90, "%")}</>}
          </>}
          {range("clear", "Transparência", 80, "%")}
        </section>
        <section>
          <h3>Texto e forma</h3>
          <label className="th-lb">Fonte
            <select className="field" value={t.font} onChange={(e) => put({ font: e.target.value })}>{[...new Set([...FONTS, t.font])].map((f) => <option key={f}>{f}</option>)}</select>
          </label>
          {!hasFont(t.font) && <p className="set-note">{t.font} não está instalada neste computador. Usando a Geist.</p>}
          <div className="th-lb">Tamanho<Seg label="Tamanho do texto" value={t.size} options={[["small", "Pequeno"], ["normal", "Normal"], ["large", "Grande"]]} onChange={(size) => put({ size })} /></div>
          <div className="th-lb">Cantos<Seg label="Cantos" value={t.corners} options={[["square", "Retos"], ["soft", "Suaves"], ["round", "Redondos"]]} onChange={(corners) => put({ corners })} /></div>
        </section>
      </Scroll>
      <div className="th-foot"><button className="btn ghost" onClick={cancel}>Cancelar</button><button className="btn primary" disabled={!t.name.trim()} onClick={commit}>Salvar tema</button></div>
      <Dialog open={ask} onOpenChange={(o) => { if (!o) setAsk(false); }}>
        <DialogBackdrop className="scrim" />
        <DialogContent className="ask" style={colors} initialFocus="[data-primary]">
          <DialogTitle className="ask-t">Salvar as mudanças do tema?</DialogTitle>
          <p className="ask-b">Se descartar, o app volta ao tema de antes.</p>
          <div className="ask-a">
            <button className="btn ghost" onClick={() => setAsk(false)}>Continuar editando</button>
            <button className="btn ghost" onClick={onDone}>Descartar</button>
            <button className="btn primary" data-primary disabled={!t.name.trim()} onClick={commit}>Salvar tema</button>
          </div>
        </DialogContent>
      </Dialog>
    </aside>
  );
}

function Color({ label, hint, value, onChange }: { label: string; hint: string; value: string; onChange: (c: string) => void }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  return (
    <div className="set-row">
      <span className="set-l">{label}<small>{hint}</small></span>
      <span className="th-color">
        <input type="color" aria-label={label} value={value} onChange={(e) => onChange(e.target.value.toUpperCase())} />
        <input className="field" aria-label={`${label}, código da cor`} value={text} maxLength={7} spellCheck={false} onBlur={() => setText(value)}
          onChange={(e) => { setText(e.target.value); if (/^#[0-9a-f]{6}$/i.test(e.target.value)) onChange(e.target.value.toUpperCase()); }} />
      </span>
    </div>
  );
}
