import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { listen } from "@tauri-apps/api/event";
import { Dialog, DialogBackdrop, DialogContent, DialogTitle } from "@ui-sdk/react/dialog";
import { ChevronRight, ExternalLink, FolderSearch, LoaderCircle, Trash2 } from "lucide-react";
import { cancelTransfer } from "../api/fileops";
import { type DupProgress, type EmptyProgress, findDuplicates, findEmpty, type Space, type SpaceNode, type SpaceProgress, spaceScan } from "../api/space";
import type { Kind } from "./data";
import { formatDate, kindOf } from "./folder";
import { formatCount, formatSize } from "./format";
import { KindIcon } from "./icons";
import { Scroll } from "./Scroll";
import { Check, Seg } from "./controls";
import { autoMark, type Group, join, type Keep, prune, squarify, without } from "./space";
import "./space.css";

// quem abre (menu da pasta, Ctrl+K) não precisa conhecer quem desenha: um estado só no módulo
type Want = { kind: "space" | "dupes" | "empty"; path: string } | null;
let want: Want = null;
const subs = new Set<() => void>();
const set = (w: Want) => { want = w; subs.forEach((f) => f()); };
export const openSpace = (path: string) => set({ kind: "space", path });
export const openDupes = (path: string) => set({ kind: "dupes", path });
export const openEmpty = (path: string) => set({ kind: "empty", path });
const useWant = () => useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => want);

let lastJob = 0;
/** nunca repete: dois trabalhos no mesmo milissegundo teriam o mesmo número, e cancelar um cancelaria o outro */
const newJob = () => (lastJob = Math.max(lastJob + 1, (Date.now() % 1e9) | 0));
const nameOf = (p: string) => p.replace(/\\$/, "").split("\\").pop() || p;
const extOfName = (n: string) => (n.includes(".") ? n.split(".").pop()!.toLowerCase() : "");
const dirOf = (p: string) => p.slice(0, p.lastIndexOf("\\")) || p;
const COLOR: Partial<Record<Kind, string>> = { text: "doc", model: "3d" };
const tint = (k: Kind) => `var(--type-${COLOR[k] ?? k})`;
const plural = (n: number, one: string, many: string) => `${formatCount(n)} ${n === 1 ? one : many}`;

export type SpaceActions = {
  go: (dir: string) => void;
  openFile: (path: string) => void;
  reveal: (path: string) => void;
  /** manda para a Lixeira com Ctrl+Z; devolve o que saiu */
  trash: (paths: string[]) => Promise<string[]>;
};

/** "Analisar espaço", "Encontrar duplicados" e "Pastas vazias": janelas abertas por openSpace/openDupes/openEmpty. */
export function SpaceViews(a: SpaceActions) {
  const w = useWant();
  const close = () => set(null);
  const act: SpaceActions = { ...a, go: (d) => { close(); a.go(d); }, reveal: (p) => { close(); a.reveal(p); } };
  return (
    <Dialog open={!!w} onOpenChange={(o) => { if (!o) close(); }}>
      <DialogBackdrop className="scrim" />
      <DialogContent className={`ask sp${w && w.kind !== "space" ? " dp" : ""}`}>
        {w?.kind === "space" && <SpaceMap key={w.path} path={w.path} a={act} onClose={close} />}
        {w?.kind === "empty" && <Empties key={w.path} path={w.path} a={act} onClose={close} />}
        {w?.kind === "dupes" && <Dupes key={w.path} path={w.path} a={act} onClose={close} />}
      </DialogContent>
    </Dialog>
  );
}

/** Roda um trabalho cancelável do Rust ouvindo o progresso dele. Fechar a janela cancela. */
export function useJob<T, P extends { job: number }>(event: string, start: (job: number) => Promise<T>) {
  const [res, setRes] = useState<T | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [prog, setProg] = useState<P | null>(null);
  const job = useRef(0);
  useEffect(() => {
    const id = (job.current = newJob());
    const un = listen<P>(event, (e) => e.payload.job === id && setProg(e.payload));
    // só vale a resposta da montagem atual: a de uma já desmontada chega como "Cancelado."
    start(id).then((r) => { if (job.current === id) setRes(r); }, (e) => { if (job.current === id) setErr(String(e)); }).finally(() => { if (job.current === id) job.current = 0; });
    return () => { un.then((f) => f()); if (job.current === id) { job.current = 0; cancelTransfer(id).catch(() => {}); } };
  }, []);
  return { res, setRes, err, prog, cancel: () => job.current && cancelTransfer(job.current) };
}

export function Working({ title, line, sub, onCancel }: { title: string; line: string; sub?: string; onCancel: () => void }) {
  return (
    <>
      <DialogTitle className="ask-t">{title}</DialogTitle>
      <div className="sp-wait" role="status">
        <LoaderCircle className="spin" size={18} aria-hidden />
        <div><p>{line}</p>{sub && <p className="sp-cur" title={sub}>{sub}</p>}</div>
      </div>
      <div className="ask-a"><button className="btn ghost" onClick={onCancel}>Cancelar</button></div>
    </>
  );
}

// ---------- espaço ----------

/** Um nível do mapa: filhos do nó (e um bloco "menores"); pasta grande mostra o próprio conteúdo dentro. */
function Tiles({ node, dir, w, h, depth, sel, onPick }: { node: SpaceNode; dir: string; w: number; h: number; depth: number; sel: string | null; onPick: (path: string, n: SpaceNode) => void }) {
  const vals = [...node.kids.map((k) => k.size), node.rest];
  const rects = squarify(vals, { x: 0, y: 0, w, h });
  return <>{rects.map((r, i) => {
    if (r.w < 2 || r.h < 2) return null;
    const style = { left: r.x, top: r.y, width: r.w, height: r.h };
    if (i === node.kids.length) {
      return <div key="rest" className="tm rest" style={style} title={`${plural(node.restN, "arquivo menor", "arquivos menores")} · ${formatSize(node.rest)}`} />;
    }
    const k = node.kids[i];
    const path = join(dir, k.name);
    const kind = kindOf(k.dir, extOfName(k.name));
    const label = r.w > 56 && r.h > 18;
    const inner = depth < 1 && k.dir && r.w > 90 && r.h > 56 && k.kids.length > 0;
    return (
      <div key={k.name} className={`tm${k.dir ? " dir" : ""}${sel === path ? " sel" : ""}`} style={{ ...style, "--c": tint(kind) } as React.CSSProperties}
        role="button" tabIndex={depth ? -1 : 0} aria-label={`${k.name}, ${formatSize(k.size)}${k.dir ? ", pasta" : ""}`}
        title={`${k.name}\n${formatSize(k.size)}${k.dir ? ` · ${plural(k.files, "arquivo", "arquivos")}` : ""}`}
        onClick={(e) => { e.stopPropagation(); onPick(path, k); }}
        onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onPick(path, k); } }}>
        {label && <span className="tm-l"><span>{k.name}</span><span className="tm-s">{formatSize(k.size)}</span></span>}
        {inner && <div className="tm-in"><Tiles node={k} dir={path} w={r.w - 6} h={r.h - 24} depth={depth + 1} sel={sel} onPick={onPick} /></div>}
      </div>
    );
  })}</>;
}

function SpaceMap({ path, a, onClose }: { path: string; a: SpaceActions; onClose: () => void }) {
  const job = useJob<Space, SpaceProgress>("space-progress", (id) => spaceScan(id, path));
  const [trail, setTrail] = useState<string[]>([]); // nomes do topo até a pasta mostrada
  const [sel, setSel] = useState<{ path: string; dir: boolean; size: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const [dim, setDim] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    if (!box.current) return;
    const ro = new ResizeObserver(([e]) => setDim({ w: e.contentRect.width, h: e.contentRect.height }));
    ro.observe(box.current);
    return () => ro.disconnect();
  }, [!!job.res]);

  if (job.err) return <><DialogTitle className="ask-t">Analisar espaço</DialogTitle><p className="ask-b">{job.err === "Cancelado." ? "Cancelado." : `Não deu para ler ${path}: ${job.err}`}</p><div className="ask-a"><button className="btn primary" onClick={onClose}>Fechar</button></div></>;
  if (!job.res) {
    const p = job.prog;
    return <Working title={`Analisando ${nameOf(path)}`} line={p ? `${plural(p.files, "arquivo", "arquivos")} · ${formatSize(p.bytes)}` : "Começando…"} sub={p?.current} onCancel={() => { job.cancel(); onClose(); }} />;
  }

  const root = job.res.root;
  const chain = [root];
  for (const n of trail) { const k = chain[chain.length - 1].kids.find((x) => x.name === n); if (!k) break; chain.push(k); }
  const node = chain[chain.length - 1];
  const here = chain.slice(1).reduce((d, n) => join(d, n.name), root.name);
  const pre = here.toLowerCase().replace(/\\?$/, "\\");
  const big = job.res.biggest.filter((b) => b.path.toLowerCase().startsWith(pre)).slice(0, 50);
  const enter = (p: string) => {
    const rel = p.slice(root.name.length).replace(/^\\/, "");
    setTrail(rel ? rel.split("\\") : []);
    setSel(null);
  };
  const pick = (p: string, n: SpaceNode) => (n.dir ? enter(p) : setSel({ path: p, dir: false, size: n.size }));
  const trash = async () => {
    if (!sel) return;
    setBusy(true); setErr(null);
    const gone = await a.trash([sel.path]).catch((e) => { setErr(String(e)); return [] as string[]; });
    setBusy(false);
    if (!gone.length) return;
    const res = job.res!;
    job.setRes({ root: prune(res.root, sel.path), biggest: res.biggest.filter((b) => !gone.includes(b.path)) });
    setSel(null);
  };

  return (
    <>
      <DialogTitle className="ask-t sp-t">
        <nav className="sp-crumbs" aria-label="Caminho">
          {chain.map((n, i) => (
            <span key={i}>
              {i > 0 && <ChevronRight size={14} strokeWidth={1.5} aria-hidden />}
              <button className="sp-crumb" disabled={i === chain.length - 1} onClick={() => { setTrail(trail.slice(0, i)); setSel(null); }}>{i ? n.name : root.name}</button>
            </span>
          ))}
        </nav>
        <span className="sp-total">{formatSize(node.size)} · {plural(node.files, "arquivo", "arquivos")}</span>
      </DialogTitle>
      <div className="sp-body">
        <div className="sp-map" ref={box} onClick={() => setSel(null)}>
          {node.size === 0 ? <div className="rb-empty">Esta pasta está vazia.</div>
            : dim.w > 0 && <Tiles node={node} dir={here} w={dim.w} h={dim.h} depth={0} sel={sel?.path ?? null} onPick={pick} />}
        </div>
        <section className="sp-side" aria-label="Maiores arquivos">
          <h3 className="sp-h">Maiores arquivos</h3>
          <Scroll area="sp-sa">
            {big.length === 0 ? <p className="rb-empty">Nenhum arquivo aqui.</p> : big.map((b) => (
              <button key={b.path} className={`sp-big${sel?.path === b.path ? " sel" : ""}`} title={b.path} onClick={() => setSel({ path: b.path, dir: false, size: b.size })}>
                <KindIcon kind={kindOf(false, extOfName(b.path))} />
                <span className="sp-bn">{nameOf(b.path)}</span>
                <span className="num">{formatSize(b.size)}</span>
              </button>
            ))}
          </Scroll>
        </section>
      </div>
      <p className={`ask-err${err ? " on" : ""}`} role="alert">{err}</p>
      <div className="ask-a sp-a">
        <span className="sp-selname" title={sel?.path}>{sel ? `${nameOf(sel.path)} · ${formatSize(sel.size)}` : "Clique numa pasta para entrar; num arquivo para escolher."}</span>
        <button className="btn ghost" disabled={!sel} onClick={() => sel && a.openFile(sel.path)}><ExternalLink size={16} strokeWidth={1.5} aria-hidden />Abrir</button>
        <button className="btn ghost" disabled={!sel} onClick={() => sel && a.reveal(sel.path)}><FolderSearch size={16} strokeWidth={1.5} aria-hidden />Mostrar na pasta</button>
        <button className="btn ghost" disabled={!sel || busy} onClick={trash}><Trash2 size={16} strokeWidth={1.5} aria-hidden />Mandar para a Lixeira</button>
        <button className="btn primary" onClick={onClose}>Fechar</button>
      </div>
    </>
  );
}

// ---------- duplicados ----------

const PHASE = { scan: "Lendo a pasta", partial: "Comparando o começo dos arquivos", full: "Comparando o conteúdo" };
// shortcut: só os primeiros grupos vão para o DOM (os que mais liberam espaço); virtualizar se pedirem ver todos
const SHOWN = 300;

function Dupes({ path, a, onClose }: { path: string; a: SpaceActions; onClose: () => void }) {
  const job = useJob<Group[], DupProgress>("dup-progress", (id) => findDuplicates(id, path));
  const [keep, setKeep] = useState<Keep>("oldest");
  const [under, setUnder] = useState("");
  const [marked, setMarked] = useState<Set<string>>(new Set());
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const groups = job.res;
  useEffect(() => { if (groups) setMarked(autoMark(groups.slice(0, SHOWN), keep, under)); }, [groups, keep, under]);
  const sizeOf = useMemo(() => new Map((groups ?? []).flatMap((g) => g.files.map((c) => [c.path, g.size] as const))), [groups]);
  const bytes = [...marked].reduce((s, p) => s + (sizeOf.get(p) ?? 0), 0);

  if (job.err) return <><DialogTitle className="ask-t">Duplicados</DialogTitle><p className="ask-b">{job.err === "Cancelado." ? "Cancelado." : `Não deu para ler ${path}: ${job.err}`}</p><div className="ask-a"><button className="btn primary" onClick={onClose}>Fechar</button></div></>;
  if (!groups) {
    const p = job.prog;
    const line = !p ? "Começando…" : p.phase === "scan" ? `${PHASE.scan} · ${plural(p.done, "arquivo", "arquivos")}` : `${PHASE[p.phase]} · ${formatCount(p.done)} de ${formatCount(p.total)}`;
    return <Working title={`Procurando duplicados em ${nameOf(path)}`} line={line} onCancel={() => { job.cancel(); onClose(); }} />;
  }

  const toggle = (p: string) => setMarked((m) => { const n = new Set(m); if (n.has(p)) n.delete(p); else n.add(p); return n; });
  const send = async () => {
    setBusy(true); setErr(null);
    const gone = await a.trash([...marked]).catch((e) => { setErr(String(e)); return [] as string[]; });
    setBusy(false); setConfirm(false);
    job.setRes(without(groups, new Set(gone)));
  };
  const waste = groups.reduce((s, g) => s + g.size * (g.files.length - 1), 0);

  if (confirm) return (
    <>
      <DialogTitle className="ask-t">Mandar {plural(marked.size, "arquivo", "arquivos")} para a Lixeira?</DialogTitle>
      <p className="ask-b">Libera {formatSize(bytes)}. Fica uma cópia de cada grupo; Ctrl+Z traz de volta.</p>
      <div className="ask-a">
        <button className="btn ghost" onClick={() => setConfirm(false)}>Cancelar</button>
        <button className="btn primary" data-primary disabled={busy} onClick={send}>Mandar para a Lixeira</button>
      </div>
    </>
  );

  return (
    <>
      <DialogTitle className="ask-t">Duplicados em {nameOf(path)}{groups.length ? ` · ${plural(groups.length, "grupo", "grupos")} · ${formatSize(waste)} repetidos` : ""}</DialogTitle>
      {groups.length === 0 ? <p className="ask-b">Nenhum arquivo repetido aqui.</p> : <>
        <div className="dp-keep">
          <Seg label="Qual cópia fica" value={keep} onChange={setKeep}
            options={[["oldest", "Manter a mais antiga"], ["newest", "A mais nova"], ["path", "A que está em…"]]} />
          {keep === "path" && <input className="field dp-under" value={under} onChange={(e) => setUnder(e.target.value)} placeholder={`${path}\\…`} aria-label="Manter a cópia dentro desta pasta" spellCheck={false} />}
        </div>
        <Scroll area="rb-sa" className="rb-list">
          {groups.slice(0, SHOWN).map((g, gi) => (
            <div key={gi} className="dp-g" role="group" aria-label={`${plural(g.files.length, "cópia", "cópias")} de ${formatSize(g.size)}`}>
              <div className="dp-gh"><KindIcon kind={kindOf(false, extOfName(g.files[0].path))} />{nameOf(g.files[0].path)}<span className="num">{g.files.length} × {formatSize(g.size)}</span></div>
              {g.files.map((c) => (
                <div key={c.path} className={`rb-row dp-row${marked.has(c.path) ? " sel" : ""}`} onClick={() => toggle(c.path)}>
                  <Check checked={marked.has(c.path)} onChange={() => toggle(c.path)} label={c.path} />
                  <span className="dp-path" title={c.path}>{dirOf(c.path)}</span>
                  <span>{formatDate(c.modified)}</span>
                  <button className="ib" aria-label="Mostrar na pasta" title="Mostrar na pasta" onClick={(e) => { e.stopPropagation(); a.reveal(c.path); }}><FolderSearch size={14} strokeWidth={1.5} aria-hidden /></button>
                </div>
              ))}
            </div>
          ))}
          {groups.length > SHOWN && <p className="rb-empty">Mostrando os {SHOWN} grupos que mais liberam espaço, de {formatCount(groups.length)}.</p>}
        </Scroll>
      </>}
      <p className={`ask-err${err ? " on" : ""}`} role="alert">{err}</p>
      <div className="ask-a">
        <button className="btn ghost" onClick={onClose}>Fechar</button>
        {groups.length > 0 && <button className="btn primary" disabled={!marked.size || busy} onClick={() => setConfirm(true)}>
          Mandar {formatCount(marked.size)} para a Lixeira{marked.size ? ` (${formatSize(bytes)})` : ""}</button>}
      </div>
    </>
  );
}

// ---------- pastas vazias ----------

function Empties({ path, a, onClose }: { path: string; a: SpaceActions; onClose: () => void }) {
  const job = useJob<string[], EmptyProgress>("empty-progress", (id) => findEmpty(id, path));
  const [off, setOff] = useState<Set<string>>(new Set()); // as que a pessoa desmarcou
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const list = job.res;

  if (job.err) return <><DialogTitle className="ask-t">Pastas vazias</DialogTitle><p className="ask-b">{job.err === "Cancelado." ? "Cancelado." : `Não deu para ler ${path}: ${job.err}`}</p><div className="ask-a"><button className="btn primary" onClick={onClose}>Fechar</button></div></>;
  if (!list) return <Working title={`Procurando pastas vazias em ${nameOf(path)}`} line={job.prog ? plural(job.prog.dirs, "pasta", "pastas") : "Começando…"} sub={job.prog?.current} onCancel={() => { job.cancel(); onClose(); }} />;

  // shortcut: só as primeiras SHOWN na tela e no envio; repetir a procura mostra o resto
  const rows = list.slice(0, SHOWN);
  const marked = rows.filter((p) => !off.has(p));
  const toggle = (p: string) => setOff((m) => { const n = new Set(m); if (n.has(p)) n.delete(p); else n.add(p); return n; });
  const send = async () => {
    setBusy(true); setErr(null);
    const gone = new Set(await a.trash(marked).catch((e) => { setErr(String(e)); return [] as string[]; }));
    setBusy(false);
    job.setRes(list.filter((p) => !gone.has(p)));
  };
  const pre = path.replace(/\\?$/, "\\");
  return (
    <>
      <DialogTitle className="ask-t">Pastas vazias em {nameOf(path)}{list.length ? ` · ${formatCount(list.length)}` : ""}</DialogTitle>
      {!list.length ? <p className="ask-b">Nenhuma pasta vazia aqui.</p> : (
        <Scroll area="rb-sa" className="rb-list">
          {rows.map((p) => (
            <div key={p} className={`rb-row dp-row${off.has(p) ? "" : " sel"}`} onClick={() => toggle(p)}>
              <Check checked={!off.has(p)} onChange={() => toggle(p)} label={p} />
              <span className="dp-path" title={p}>{p.startsWith(pre) ? p.slice(pre.length) : p}</span>
              <span />
              <button className="ib" aria-label="Mostrar na pasta" title="Mostrar na pasta" onClick={(e) => { e.stopPropagation(); a.reveal(p); }}><FolderSearch size={14} strokeWidth={1.5} aria-hidden /></button>
            </div>
          ))}
          {list.length > SHOWN && <p className="rb-empty">Mostrando as primeiras {SHOWN}, de {formatCount(list.length)}.</p>}
        </Scroll>
      )}
      <p className={`ask-err${err ? " on" : ""}`} role="alert">{err}</p>
      <div className="ask-a">
        <button className="btn ghost" onClick={onClose}>Fechar</button>
        {list.length > 0 && <button className="btn primary" disabled={!marked.length || busy} onClick={send}>Mandar {formatCount(marked.length)} para a Lixeira</button>}
      </div>
    </>
  );
}
