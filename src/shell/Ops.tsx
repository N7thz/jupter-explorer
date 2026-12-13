import { useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { Dialog, DialogBackdrop, DialogContent, DialogTitle } from "@ui-sdk/react/dialog";
import { AlertTriangle, Check, LoaderCircle, X } from "lucide-react";
import { cancelTransfer, compress, createFolder, extract, type Moved, type OpSummary, type OpsProgress, renameItem, restoreItems, transfer, trashItems } from "../api/fileops";
import type { Item } from "./folder";
import { virtualOf } from "./saved";
import { formatCount } from "./format";
import { applyRule, batchProblem, nameProblem, type Rule } from "./renameRule";
import { recycleFind, recycleRestore } from "../api/organize";
import { listDir } from "../api/fs";
import { type Choice, type Conflict, ConflictDialog, findConflicts } from "./Conflict";

const nameOf = (p: string) => p.split("\\").pop() ?? p;
const dirOf = (p: string) => p.slice(0, p.lastIndexOf("\\")) || p;
const plural = (n: number, one: string, many: string) => `${formatCount(n)} ${n === 1 ? one : many}`;

/** O que dá para desfazer de uma operação concluída. */
type Undo =
  | { kind: "rename"; pairs: Moved[] }
  | { kind: "trash"; paths: string[] }
  | { kind: "copy"; made: string[] }
  | { kind: "move"; pairs: Moved[] }
  /** colou substituindo: desfaz a cópia/movimento e tira os antigos da Lixeira */
  | { kind: "replace"; inner?: Undo; ids: string[] }
  /** várias etapas (mesclar pastas): desfaz da última para a primeira */
  | { kind: "group"; list: Undo[] };

type Strip =
  | { state: "running"; id: number; title: string; progress?: OpsProgress; total: number }
  | { state: "done"; title: string; sub?: string; undo?: Undo; errors: OpSummary["errors"]; reveal?: string };

type Ask =
  | { kind: "trash"; items: Item[] }
  | { kind: "move"; paths: string[]; dest: string }
  | { kind: "rename"; items: Item[] };

const errText = (e: unknown) => String(e).replace(/^Error: /, "");

/** Recortar/copiar/colar, Lixeira, renomear e Desfazer (Ctrl+Z). */
export function useOps(onReveal: (path: string) => void) {
  const [clip, setClip] = useState<{ paths: string[]; mode: "copy" | "move" } | null>(null);
  const [strip, setStrip] = useState<Strip | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [conflict, setConflict] = useState<{ list: Conflict[]; dest: string; done: (c: Map<string, Choice> | null) => void } | null>(null);
  const history = useRef<Undo[]>([]);
  const busy = strip?.state === "running";

  useEffect(() => {
    const un = listen<OpsProgress>("ops-progress", (e) =>
      setStrip((s) => (s?.state === "running" && s.id === e.payload.job ? { ...s, progress: e.payload } : s)));
    return () => { un.then((f) => f()); };
  }, []);

  // sucesso some sozinho; erro fica até dispensar
  useEffect(() => {
    if (strip?.state !== "done" || strip.errors.length) return;
    const t = setTimeout(() => setStrip(null), 6000);
    return () => clearTimeout(t);
  }, [strip]);

  const finish = (title: string, s: OpSummary, undo: Undo | undefined, sub?: string) => {
    if (undo) history.current = [...history.current.slice(-19), undo];
    setStrip({ state: "done", title, sub, undo, errors: s.errors, reveal: s.done[0]?.to || undefined });
  };

  /** Copia/move `paths` para `dest` resolvendo conflitos; "Mesclar" repete isto com o conteúdo da pasta dentro da que já existe.
   *  Devolve o que dá para desfazer, na ordem em que aconteceu. null = cancelou na primeira janela (nada mudou). */
  const step = async (id: number, title: string, paths: string[], dest: string, mode: "copy" | "move", top: boolean):
    Promise<{ undos: Undo[]; s: OpSummary } | null> => {
    const undos: Undo[] = [];
    const s: OpSummary = { done: [], errors: [], cancelled: false };
    let trashed: string[] = [];
    let ids: string[] = [];
    let merge: Conflict[] = [];
    try {
      const list = await findConflicts(paths, dest);
      if (list.length) {
        const ch = await new Promise<Map<string, Choice> | null>((done) => setConflict({ list, dest, done }));
        setConflict(null);
        if (!ch) return top ? null : { undos, s: { ...s, cancelled: true } };
        const replace = list.filter((c) => ch.get(c.src) === "replace");
        if (replace.length) {
          const t = await trashItems(replace.map((c) => c.dst));
          trashed = t.done.map((d) => d.from);
          s.errors.push(...t.errors);
          ids = trashed.length ? await recycleFind(trashed) : [];
        }
        merge = list.filter((c) => ch.get(c.src) === "merge");
        // pula os escolhidos, os mesclados (vão por dentro) e os que não deu para tirar do caminho (senão virariam "nome (2)" sem pedir)
        const keep = new Set(list.filter((c) => ch.get(c.src) === "skip" || ch.get(c.src) === "merge" || (ch.get(c.src) === "replace" && !trashed.includes(c.dst))).map((c) => c.src));
        paths = paths.filter((p) => !keep.has(p));
      }
    } catch (e) {
      s.errors.push({ path: dest, message: errText(e) });
      return { undos, s };
    }
    if (paths.length) {
      setStrip({ state: "running", id, title, total: paths.length });
      try {
        const t = await transfer(id, paths, dest, mode);
        s.done.push(...t.done); s.errors.push(...t.errors); s.cancelled = t.cancelled;
        if (t.done.length) undos.push(mode === "copy" ? { kind: "copy", made: t.done.map((d) => d.to) } : { kind: "move", pairs: t.done });
      } catch (e) {
        s.errors.push({ path: paths[0], message: errText(e) });
      }
    }
    // antigos substituídos voltam da Lixeira depois de desfeita a cópia (a desfeita vai para a Lixeira com o mesmo nome)
    if (ids.length) undos.unshift({ kind: "replace", inner: undos.pop(), ids });
    for (const c of merge) {
      if (s.cancelled) break;
      let inner: string[];
      try { inner = (await listDir(c.src)).map((e) => e.path); } catch (e) { s.errors.push({ path: c.src, message: errText(e) }); continue; }
      const r = await step(id, title, inner, c.dst, mode, false);
      if (!r) continue;
      undos.push(...r.undos); s.done.push(...r.s.done); s.errors.push(...r.s.errors); s.cancelled ||= r.s.cancelled;
      // movendo: a pasta de origem que ficou vazia vai para a Lixeira (Ctrl+Z traz de volta antes de devolver o conteúdo)
      if (mode === "move" && !r.s.cancelled && !(await listDir(c.src).catch(() => [1])).length) {
        const t = await trashItems([c.src]).catch(() => null);
        if (t?.done.length) undos.push({ kind: "trash", paths: [c.src] });
      }
    }
    return { undos, s };
  };

  /** false = cancelou na janela de conflito (nada mudou) */
  const run = async (title: string, paths: string[], dest: string, mode: "copy" | "move"): Promise<boolean> => {
    const id = (Date.now() % 1e9) | 0;
    const r = await step(id, title, paths, dest, mode, true);
    if (!r) return false;
    const { s, undos } = r;
    const undo: Undo | undefined = undos.length > 1 ? { kind: "group", list: undos } : undos[0];
    const n = s.done.length;
    if (!n && !s.cancelled) {
      finish(s.errors.length ? "Não deu para concluir" : "Nada foi colado", s, undo, s.errors.length ? undefined : "Todos os itens foram pulados.");
      return true;
    }
    const verb = mode === "copy" ? ["copiado", "copiados"] : ["movido", "movidos"];
    const head = s.cancelled ? `${mode === "copy" ? "Cópia" : "Movimento"} cancelado · ${plural(n, verb[0], verb[1])}` : `${plural(n, `item ${verb[0]}`, `itens ${verb[1]}`)} para ${nameOf(dest) || dest}`;
    finish(s.errors.length ? `${head} · ${plural(s.errors.length, "falhou", "falharam")}` : head, s, undo);
    return true;
  };

  /** trabalho longo com faixa de progresso que gera um item novo (zip, pasta extraída) */
  const make = async (title: string, total: number, work: (job: number) => Promise<string>, done: (out: string) => string) => {
    const id = (Date.now() % 1e9) | 0;
    setStrip({ state: "running", id, title, total });
    try {
      const out = await work(id);
      finish(done(out), { done: [{ from: "", to: out }], errors: [], cancelled: false }, { kind: "copy", made: [out] });
    } catch (e) {
      const msg = errText(e);
      if (msg === "Cancelado.") setStrip({ state: "done", title: "Cancelado", errors: [] });
      else finish("Não deu para concluir", { done: [], errors: [{ path: "", message: msg }], cancelled: false }, undefined);
    }
  };

  const doTrash = async (paths: string[]) => {
    try {
      const s = await trashItems(paths);
      const n = s.done.length;
      finish(s.errors.length ? `${plural(n, "item foi", "itens foram")} para a Lixeira · ${plural(s.errors.length, "falhou", "falharam")}` : `${plural(n, "item foi", "itens foram")} para a Lixeira`,
        s, n ? { kind: "trash", paths: s.done.map((d) => d.from) } : undefined);
    } catch (e) { finish("Não foi para a Lixeira", { done: [], errors: [{ path: paths[0], message: errText(e) }], cancelled: false }, undefined); }
  };

  const doRename = async (pairs: { path: string; name: string }[]) => {
    const done: Moved[] = [];
    const errors: OpSummary["errors"] = [];
    for (const p of pairs) {
      if (nameOf(p.path) === p.name) continue;
      try { done.push({ from: p.path, to: await renameItem(p.path, p.name) }); } catch (e) { errors.push({ path: p.path, message: errText(e) }); }
    }
    const head = done.length === 1 && !errors.length ? `Renomeado para “${nameOf(done[0].to)}”` : plural(done.length, "item renomeado", "itens renomeados");
    finish(errors.length ? (done.length ? `${head} · ${plural(errors.length, "falhou", "falharam")}` : "Não deu para renomear") : head,
      { done, errors, cancelled: false }, done.length ? { kind: "rename", pairs: done } : undefined);
  };

  const revert = async (u: Undo): Promise<void> => {
    if (u.kind === "group") { for (const x of [...u.list].reverse()) await revert(x); }
    else if (u.kind === "replace") {
      if (u.inner) await revert(u.inner);
      await recycleRestore(u.ids); // por id: a cópia desfeita também está na Lixeira com o mesmo nome
    } else if (u.kind === "rename") for (const p of [...u.pairs].reverse()) await renameItem(p.to, nameOf(p.from));
    else if (u.kind === "trash") await restoreItems(u.paths);
    else if (u.kind === "copy") await trashItems(u.made); // as cópias vão para a Lixeira, nunca apagadas de vez
    else {
      // devolve cada item para a pasta de onde veio
      const byDir = new Map<string, string[]>();
      for (const p of u.pairs) byDir.set(dirOf(p.from), [...(byDir.get(dirOf(p.from)) ?? []), p.to]);
      for (const [dir, paths] of byDir) await transfer((Date.now() % 1e9) | 0, paths, dir, "move");
    }
  };

  const undo = async () => {
    const u = history.current.pop();
    if (!u || busy) return;
    try {
      await revert(u);
      setStrip({ state: "done", title: "Desfeito", sub: u.kind === "copy" ? "As cópias foram para a Lixeira." : undefined, errors: [] });
    } catch (e) {
      setStrip({ state: "done", title: "Não deu para desfazer", errors: [{ path: "", message: errText(e) }] });
    }
  };

  const api = {
    clip,
    busy,
    copy: (paths: string[]) => paths.length && setClip({ paths, mode: "copy" }),
    cut: (paths: string[]) => paths.length && setClip({ paths, mode: "move" }),
    /** cola na pasta; mover vários pede confirmação */
    paste: (dest: string) => {
      if (!clip || busy || virtualOf(dest)) return; // pasta virtual (etiqueta:, busca:) não recebe itens
      if (clip.mode === "move" && clip.paths.length > 1) { setAsk({ kind: "move", paths: clip.paths, dest }); return; }
      const c = clip;
      run(c.mode === "copy" ? `Copiando para ${nameOf(dest)}` : `Movendo para ${nameOf(dest)}`, c.paths, dest, c.mode)
        .then((ok) => { if (ok && c.mode === "move") setClip(null); }); // recortado só cola uma vez
    },
    /** copia ou move direto para outra pasta (F5/F6 nos dois painéis); mover vários pede confirmação */
    send: (paths: string[], dest: string, mode: "copy" | "move") => {
      if (!paths.length || busy || virtualOf(dest)) return;
      if (mode === "move" && paths.length > 1) { setAsk({ kind: "move", paths, dest }); return; }
      run(mode === "copy" ? `Copiando para ${nameOf(dest)}` : `Movendo para ${nameOf(dest)}`, paths, dest, mode);
    },
    /** um item vai direto (dá para desfazer); vários pedem confirmação */
    trash: (items: Item[]) => {
      if (!items.length || busy) return;
      if (items.length === 1) doTrash([items[0].path]); else setAsk({ kind: "trash", items });
    },
    rename: (items: Item[]) => { if (items.length && !busy) setAsk({ kind: "rename", items }); },
    /** cria "Nova pasta" e já abre o renomear dela (Ctrl+Z manda para a Lixeira) */
    newFolder: async (dir: string) => {
      if (virtualOf(dir)) return;
      try {
        const p = await createFolder(dir);
        history.current = [...history.current.slice(-19), { kind: "copy", made: [p] }];
        onReveal(p);
        setAsk({ kind: "rename", items: [{ name: nameOf(p), path: p, kind: "folder", modified: "", mtime: 0, size: 0, isDir: true, ext: "" }] });
      } catch (e) { setStrip({ state: "done", title: "Não deu para criar a pasta", errors: [{ path: "", message: errText(e) }] }); }
    },
    extract: (it: Item) => { if (!busy) make(`Extraindo ${it.name}`, 1, (job) => extract(job, it.path), (out) => `Extraído em ${nameOf(out)}`); },
    compress: (paths: string[]) => {
      if (paths.length && !busy) make(`Compactando ${paths.length === 1 ? nameOf(paths[0]) : plural(paths.length, "item", "itens")}`, 1, (job) => compress(job, paths), (out) => `Compactado em ${nameOf(out)}`);
    },
    /** aviso avulso na mesma faixa (com erro, fica até dispensar) */
    notify: (title: string, error?: string) => setStrip({ state: "done", title, errors: error ? [{ path: "", message: error }] : [] }),
    undo,
  };

  const ui = (
    <>
      {strip && <OpsStrip s={strip} onReveal={onReveal} onClose={() => setStrip(null)}
        onCancel={() => strip.state === "running" && cancelTransfer(strip.id)}
        onUndo={() => { if (strip.state === "done" && strip.undo && history.current[history.current.length - 1] === strip.undo) undo(); }} />}
      <Dialog open={!!ask} onOpenChange={(o) => { if (!o) setAsk(null); }}>
        <DialogBackdrop className="scrim" />
        <DialogContent className="ask" initialFocus={ask?.kind === "rename" ? "#rn-0" : "[data-primary]"}>
          {ask?.kind === "trash" && (
            <Confirm title={`Mandar ${formatCount(ask.items.length)} itens para a Lixeira?`}
              body={`${ask.items.slice(0, 3).map((i) => i.name).join(", ")}${ask.items.length > 3 ? ` e mais ${formatCount(ask.items.length - 3)}` : ""}. Dá para desfazer com Ctrl+Z ou pela Lixeira do Windows.`}
              action="Mandar para a Lixeira" onCancel={() => setAsk(null)} onOk={() => { setAsk(null); doTrash(ask.items.map((i) => i.path)); }} />
          )}
          {ask?.kind === "move" && (
            <Confirm title={`Mover ${formatCount(ask.paths.length)} itens para ${nameOf(ask.dest)}?`}
              body={`Saem de ${dirOf(ask.paths[0])}. Dá para desfazer com Ctrl+Z.`}
              action="Mover" onCancel={() => setAsk(null)}
              onOk={() => { setAsk(null); run(`Movendo para ${nameOf(ask.dest)}`, ask.paths, ask.dest, "move").then((ok) => { if (ok) setClip((c) => (c?.paths === ask.paths ? null : c)); }); }} />
          )}
          {ask?.kind === "rename" && <Rename items={ask.items} onCancel={() => setAsk(null)} onOk={(pairs) => { setAsk(null); doRename(pairs); }} />}
        </DialogContent>
      </Dialog>
      {conflict && <ConflictDialog key={conflict.dest} list={conflict.list} dest={conflict.dest} onDone={conflict.done} />}
    </>
  );

  return { ...api, ui };
}

function Confirm({ title, body, action, onOk, onCancel }: { title: string; body: string; action: string; onOk: () => void; onCancel: () => void }) {
  return (
    <>
      <DialogTitle className="ask-t">{title}</DialogTitle>
      <p className="ask-b">{body}</p>
      <div className="ask-a"><button className="btn ghost" onClick={onCancel}>Cancelar</button><button className="btn primary" data-primary onClick={onOk}>{action}</button></div>
    </>
  );
}

function Rename({ items, onOk, onCancel }: { items: Item[]; onOk: (pairs: { path: string; name: string }[]) => void; onCancel: () => void }) {
  const one = items.length === 1 ? items[0] : undefined;
  const [name, setName] = useState(one?.name ?? "");
  const [rule, setRule] = useState<Rule>({ mode: "replace", find: "", with: "" });
  const input = useRef<HTMLInputElement>(null);
  // no nome único, seleciona só a parte antes da extensão, como no Explorer
  useEffect(() => {
    const el = input.current;
    if (!el || !one) return;
    const dot = one.isDir ? -1 : one.name.lastIndexOf(".");
    requestAnimationFrame(() => el.setSelectionRange(0, dot > 0 ? dot : one.name.length));
  }, []);
  const names = useMemo(() => (one ? [name] : applyRule(items, rule)), [one, name, items, rule]);
  const problem = one ? nameProblem(name) : batchProblem(names);
  const changed = names.some((n, i) => n !== items[i].name);
  const ok = !problem && changed;
  const submit = (e: React.FormEvent) => { e.preventDefault(); if (ok) onOk(items.map((it, i) => ({ path: it.path, name: names[i] }))); };

  return (
    <form onSubmit={submit}>
      <DialogTitle className="ask-t">{one ? "Renomear" : `Renomear ${formatCount(items.length)} itens`}</DialogTitle>
      {one ? (
        <input id="rn-0" ref={input} className="field" value={name} onChange={(e) => setName(e.target.value)} spellCheck={false} aria-label="Nome novo" />
      ) : (
        <>
          <div className="seg" role="radiogroup" aria-label="Como renomear">
            <button type="button" role="radio" aria-checked={rule.mode === "replace"} className={rule.mode === "replace" ? "on" : ""} onClick={() => setRule({ mode: "replace", find: "", with: "" })}>Substituir texto</button>
            <button type="button" role="radio" aria-checked={rule.mode === "number"} className={rule.mode === "number" ? "on" : ""} onClick={() => setRule({ mode: "number", base: "", start: 1 })}>Numerar</button>
          </div>
          {rule.mode === "replace" ? (
            <div className="row2">
              <label>Procurar<input id="rn-0" className="field" value={rule.find} onChange={(e) => setRule({ ...rule, find: e.target.value })} spellCheck={false} /></label>
              <label>Trocar por<input className="field" value={rule.with} onChange={(e) => setRule({ ...rule, with: e.target.value })} spellCheck={false} /></label>
            </div>
          ) : (
            <div className="row2">
              <label>Nome<input id="rn-0" className="field" value={rule.base} placeholder="Viagem" onChange={(e) => setRule({ ...rule, base: e.target.value })} spellCheck={false} /></label>
              <label>Começa em<input className="field" type="number" min={0} value={rule.start} onChange={(e) => setRule({ ...rule, start: Math.max(0, Number(e.target.value) || 0) })} /></label>
            </div>
          )}
          <ul className="rn-prev" aria-label="Prévia dos nomes">
            {items.slice(0, 4).map((it, i) => <li key={it.path}><span className="old">{it.name}</span><span className="arr">→</span><span>{names[i]}</span></li>)}
            {items.length > 4 && <li className="more">e mais {formatCount(items.length - 4)}</li>}
          </ul>
        </>
      )}
      <p className={`ask-err${problem && changed ? " on" : ""}`} role="alert">{changed ? problem : ""}</p>
      <div className="ask-a"><button type="button" className="btn ghost" onClick={onCancel}>Cancelar</button><button className="btn primary" type="submit" disabled={!ok}>Renomear</button></div>
    </form>
  );
}

function OpsStrip({ s, onReveal, onCancel, onUndo, onClose }: { s: Strip; onReveal: (p: string) => void; onCancel: () => void; onUndo: () => void; onClose: () => void }) {
  if (s.state === "running") {
    const p = s.progress;
    const pct = p ? (p.done / Math.max(1, p.total)) * 100 : 0;
    return (
      <div className="job ops" role="status" aria-live="polite">
        <span className="ico"><LoaderCircle className="spin" size={18} aria-hidden /></span>
        <span className="ttl">{s.title} · {formatCount(Math.min((p?.done ?? 0) + 1, p?.total ?? s.total))} de {formatCount(p?.total ?? s.total)}</span>
        <span className="sub"><span className="cur">{p?.current ? nameOf(p.current) : "Preparando…"}</span><span className="bar"><i style={{ width: `${pct}%` }} /></span>{Math.round(pct)}%</span>
        <span className="acts"><button className="btn ghost" onClick={onCancel}>Cancelar</button></span>
      </div>
    );
  }
  const bad = s.errors.length > 0;
  const first = s.errors[0];
  return (
    <div className={`job ops ${bad ? "bad" : "ok"}`} role={bad ? "alert" : "status"}>
      <span className="ico">{bad ? <AlertTriangle size={18} aria-hidden /> : <Check size={18} aria-hidden />}</span>
      <span className="ttl">{s.title}</span>
      <span className="sub">{bad ? `${first.path ? `${nameOf(first.path)}: ` : ""}${first.message}${s.errors.length > 1 ? ` (e mais ${formatCount(s.errors.length - 1)})` : ""}` : s.sub ?? (s.undo ? "Ctrl+Z desfaz" : "")}</span>
      <span className="acts">
        {s.reveal && !bad && <button className="btn ghost" onClick={() => onReveal(s.reveal!)}>Mostrar</button>}
        {s.undo && <button className="btn ghost" onClick={onUndo}>Desfazer</button>}
        <button className="ib" aria-label="Dispensar" onClick={onClose}><X size={16} aria-hidden /></button>
      </span>
    </div>
  );
}
