import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { Dialog, DialogBackdrop, DialogContent, DialogTitle } from "@ui-sdk/react/dialog";
import { AlertTriangle, Check, LoaderCircle, X } from "lucide-react";
import { cancelTransfer, compress, createFolder, extract, type Moved, type OpSummary, type OpsProgress, renameItem, restoreItems, transfer, trashItems } from "../api/fileops";
import type { Item } from "./folder";
import { virtualOf } from "./saved";
import { formatCount } from "./format";
import { Rename } from "./Rename";
import { blocker, type Entry, entry, itemsOf, lastUndoable, push, redoBlocker, type Undo } from "./history";
import { History } from "./OpsHistory";
import { fileInfo } from "../api/preview";
import { recycleFind, recycleRestore } from "../api/organize";
import { listDir } from "../api/fs";
import { confirmText, isVfs, usesVfs, vfsScheme } from "./vfs";
import { vfsDelete, vfsTransfer } from "../api/vfs";
import type { Step } from "./sync";
import { type Choice, type Conflict, ConflictDialog, findConflicts } from "./Conflict";

const nameOf = (p: string) => p.split(/[\\/]/).pop() ?? p;
const dirOf = (p: string) => p.slice(0, Math.max(p.lastIndexOf("\\"), p.lastIndexOf("/"))) || p;
const plural = (n: number, one: string, many: string) => `${formatCount(n)} ${n === 1 ? one : many}`;

type Strip =
  | { state: "running"; id: number; title: string; progress?: OpsProgress; total: number }
  | { state: "done"; title: string; sub?: string; undo?: Undo; errors: OpSummary["errors"]; reveal?: string };

type Ask =
  | { kind: "trash"; items: Item[] }
  | { kind: "vdelete"; items: Item[] }
  | { kind: "move"; paths: string[]; dest: string }
  | { kind: "rename"; items: Item[] }
  | { kind: "password"; item: Item; bad: boolean };

const errText = (e: unknown) => String(e).replace(/^Error: /, "");

/** Recortar/copiar/colar, Lixeira, renomear e Desfazer (Ctrl+Z). */
export function useOps(onReveal: (path: string) => void) {
  const [clip, setClip] = useState<{ paths: string[]; mode: "copy" | "move" } | null>(null);
  const [strip, setStrip] = useState<Strip | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [conflict, setConflict] = useState<{ list: Conflict[]; dest: string; done: (c: Map<string, Choice> | null) => void } | null>(null);
  // histórico das últimas operações; o ref acompanha o estado para quem lê fora do render (Ctrl+Z, faixa)
  const [log, setLog] = useState<Entry[]>([]);
  const logRef = useRef<Entry[]>([]);
  const setLogBoth = (f: (l: Entry[]) => Entry[]) => { logRef.current = f(logRef.current); setLog(logRef.current); };
  const [histOpen, setHistOpen] = useState(false);
  const [why, setWhy] = useState(new Map<number, string>());
  const [undoing, setUndoing] = useState(false);
  /** ids do que foi desfeito, na ordem; uma operação nova esvazia (como em qualquer editor) */
  const redoStack = useRef<number[]>([]);
  const record = (title: string, undo?: Undo, items?: string[]) => { redoStack.current = []; setLogBoth((l) => push(l, entry(title, items ?? itemsOf(undo), undo))); };
  const busy = strip?.state === "running" || undoing;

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
    record(title, undo, undo ? undefined : s.done.map((d) => d.to).filter(Boolean));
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
        // aparelho/servidor: sempre cópia (apagar do outro lado é de vez); a cópia para dentro deles não tem Ctrl+Z (não há Lixeira lá)
        const v = usesVfs(paths, dest);
        const t = v ? await vfsTransfer(id, paths, dest) : await transfer(id, paths, dest, mode);
        s.done.push(...t.done); s.errors.push(...t.errors); s.cancelled = t.cancelled;
        if (t.done.length && !isVfs(dest)) undos.push(mode === "copy" || v ? { kind: "copy", made: t.done.map((d) => d.to) } : { kind: "move", pairs: t.done });
      } catch (e) {
        s.errors.push({ path: paths[0], message: errText(e) });
      }
    }
    // antigos substituídos voltam da Lixeira depois de desfeita a cópia (a desfeita vai para a Lixeira com o mesmo nome)
    if (ids.length) undos.unshift({ kind: "replace", inner: undos.pop(), ids, paths: trashed });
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

  /** Copia o que a comparação de pastas escolheu. A cópia fica pronta antes de o antigo sair: se algo falhar, ele continua no lugar. */
  const sync = async (list: Step[]) => {
    if (busy) return;
    const id = (Date.now() % 1e9) | 0;
    const undos: Undo[] = [];
    const s: OpSummary = { done: [], errors: [], cancelled: false };
    for (const [i, st] of list.entries()) {
      setStrip({ state: "running", id, title: `Copiando para ${nameOf(st.dest) || st.dest}${list.length > 1 ? ` (pasta ${i + 1} de ${list.length})` : ""}`, total: st.paths.length });
      try {
        const t = await transfer(id, st.paths, st.dest, "copy");
        s.errors.push(...t.errors);
        const old = new Map(st.replace.map((p) => [nameOf(p).toLowerCase(), p]));
        const swap = t.done.filter((d) => old.has(nameOf(d.from).toLowerCase()));
        const fresh = t.done.filter((d) => !swap.includes(d));
        if (fresh.length) { s.done.push(...fresh); undos.push({ kind: "copy", made: fresh.map((d) => d.to) }); }
        if (swap.length) {
          const oldOf = (d: Moved) => old.get(nameOf(d.from).toLowerCase())!;
          const out = new Set((await trashItems(swap.map(oldOf))).done.map((d) => d.from));
          const ok: Moved[] = [];
          for (const d of swap) {
            if (out.has(oldOf(d))) ok.push({ from: d.from, to: await renameItem(d.to, nameOf(oldOf(d))) });
            else {
              await trashItems([d.to]).catch(() => null);
              s.errors.push({ path: oldOf(d), message: `a versão antiga não pôde ir para a Lixeira (o disco pode não ter uma) e continua no lugar; a nova ficou como “${nameOf(d.to)}” se ainda aparecer` });
            }
          }
          if (ok.length) {
            const paths = ok.map((d) => d.to);
            s.done.push(...ok);
            undos.push({ kind: "replace", inner: { kind: "copy", made: paths }, ids: await recycleFind(paths), paths });
          }
        }
        if (t.cancelled) { s.cancelled = true; break; }
      } catch (e) { s.errors.push({ path: st.dest, message: errText(e) }); }
    }
    const n = s.done.length;
    const head = `${s.cancelled ? "Cópia cancelada · " : ""}${plural(n, "item copiado", "itens copiados")} entre as pastas`;
    finish(s.errors.length ? `${head} · ${plural(s.errors.length, "falhou", "falharam")}` : head, s, undos.length > 1 ? { kind: "group", list: undos } : undos[0]);
  };

  /** Regra automática: move um arquivo sem perguntar; nome repetido vira "nome (2)". Devolve onde ficou. */
  const auto = async (path: string, dest: string, title: string): Promise<string | null> => {
    const s = await transfer((Date.now() % 1e9) | 0, [path], dest, "move").catch((e): OpSummary => ({ done: [], errors: [{ path, message: errText(e) }], cancelled: false }));
    const undo: Undo | undefined = s.done.length ? { kind: "move", pairs: s.done } : undefined;
    const t = undo ? title : "Uma regra não conseguiu mover o arquivo";
    record(t, undo, undo ? undefined : [path]);
    // não cobre o progresso de outra operação: aí fica só no histórico
    setStrip((x) => (x?.state === "running" ? x : { state: "done", title: t, undo, errors: s.errors, reveal: s.done[0]?.to }));
    return s.done[0]?.to ?? null;
  };

  /** trabalho longo com faixa de progresso que gera um item novo (zip, pasta extraída) */
  const make = async (title: string, total: number, work: (job: number) => Promise<string>, done: (out: string) => string, handled?: (msg: string) => boolean) => {
    const id = (Date.now() % 1e9) | 0;
    setStrip({ state: "running", id, title, total });
    try {
      const out = await work(id);
      finish(done(out), { done: [{ from: "", to: out }], errors: [], cancelled: false }, { kind: "copy", made: [out] });
    } catch (e) {
      const msg = errText(e);
      if (handled?.(msg)) setStrip(null);
      else if (msg === "Cancelado.") setStrip({ state: "done", title: "Cancelado", errors: [] });
      else finish("Não deu para concluir", { done: [], errors: [{ path: "", message: msg }], cancelled: false }, undefined);
    }
  };

  /** compactado com senha: pergunta e tenta de novo */
  const doExtract = (item: Item, password?: string) => make(`Extraindo ${item.name}`, 1, (job) => extract(job, item.path, password), (out) => `Extraído em ${nameOf(out)}`,
    (msg) => { const ask = /^Senha (necessária|incorreta)/.exec(msg); if (ask) setAsk({ kind: "password", item, bad: ask[1] === "incorreta" }); return !!ask; });

  const doTrash = async (paths: string[]) => {
    try {
      const s = await trashItems(paths);
      const n = s.done.length;
      finish(s.errors.length ? `${plural(n, "item foi", "itens foram")} para a Lixeira · ${plural(s.errors.length, "falhou", "falharam")}` : `${plural(n, "item foi", "itens foram")} para a Lixeira`,
        s, n ? { kind: "trash", paths: s.done.map((d) => d.from) } : undefined);
      return s.done.map((d) => d.from);
    } catch (e) { finish("Não foi para a Lixeira", { done: [], errors: [{ path: paths[0], message: errText(e) }], cancelled: false }, undefined); return []; }
  };

  const doVDelete = async (items: Item[]) => {
    try {
      const s = await vfsDelete(items.map((i) => i.path));
      const n = s.done.length;
      finish(`${plural(n, "item apagado", "itens apagados")} de vez${s.errors.length ? ` · ${plural(s.errors.length, "falhou", "falharam")}` : ""}`, s, undefined, "Não há Lixeira lá: sem Ctrl+Z.");
    } catch (e) { finish("Não foi apagado", { done: [], errors: [{ path: items[0].path, message: errText(e) }], cancelled: false }, undefined); }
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

  /** Faz de novo o que `revert` desfez; devolve o que serve para desfazer outra vez. */
  const again = async (u: Undo): Promise<Undo> => {
    if (u.kind === "group") { const list: Undo[] = []; for (const x of u.list) list.push(await again(x)); return { kind: "group", list }; }
    if (u.kind === "replace") {
      // a cópia desfeita e o antigo têm o mesmo caminho: acha a cópia antes de o antigo voltar para a Lixeira
      const copies = u.inner?.kind === "copy" ? await recycleFind(u.inner.made) : [];
      const t = await trashItems(u.paths);
      if (t.errors.length) throw t.errors[0].message;
      const ids = await recycleFind(u.paths);
      if (copies.length) await recycleRestore(copies);
      return { ...u, ids, inner: u.inner && (copies.length ? u.inner : await again(u.inner)) };
    }
    if (u.kind === "rename") { for (const p of u.pairs) await renameItem(p.from, nameOf(p.to)); return u; }
    if (u.kind === "copy") { await restoreItems(u.made); return u; }
    if (u.kind === "trash") { const t = await trashItems(u.paths); if (t.errors.length) throw t.errors[0].message; return u; }
    const byDir = new Map<string, string[]>();
    for (const p of u.pairs) byDir.set(dirOf(p.to), [...(byDir.get(dirOf(p.to)) ?? []), p.from]);
    const pairs: Moved[] = [];
    for (const [dir, paths] of byDir) { const t = await transfer((Date.now() % 1e9) | 0, paths, dir, "move"); pairs.push(...t.done); if (t.errors.length) throw t.errors[0].message; }
    return { kind: "move", pairs };
  };

  const exists = (p: string) => fileInfo(p).then(() => true, () => false);
  const inBin = (paths: string[]) => recycleFind(paths).then((ids) => ids.length, () => 0);

  /** Desfaz uma operação do histórico, se os arquivos ainda estão onde ela os deixou. */
  const undoEntry = async (id: number) => {
    const e = logRef.current.find((x) => x.id === id);
    if (!e?.undo || e.undone || busy) return;
    setUndoing(true);
    try {
      const b = await blocker(e.undo, exists, inBin);
      if (b) {
        setWhy((m) => new Map(m).set(id, b));
        setStrip({ state: "done", title: `Não dá para desfazer “${e.title}”`, errors: [{ path: "", message: b }] });
        return;
      }
      await revert(e.undo);
      setLogBoth((l) => push(l.map((x) => (x.id === id ? { ...x, undone: true } : x)), entry(`Desfeito: ${e.title}`, e.items)));
      redoStack.current.push(id);
      setWhy((m) => { const n = new Map(m); n.delete(id); return n; });
      setStrip({ state: "done", title: "Desfeito", sub: e.undo.kind === "copy" ? "O que foi criado foi para a Lixeira. Ctrl+Y refaz." : "Ctrl+Y refaz", errors: [] });
    } catch (err) {
      setWhy((m) => new Map(m).set(id, errText(err)));
      setStrip({ state: "done", title: "Não deu para desfazer", errors: [{ path: "", message: errText(err) }] });
    } finally { setUndoing(false); }
  };

  /** Refaz uma operação desfeita, se os arquivos ainda estão como o desfazer os deixou. */
  const redoEntry = async (id: number) => {
    const e = logRef.current.find((x) => x.id === id);
    if (!e?.undo || !e.undone || busy) return;
    setUndoing(true);
    try {
      const b = await redoBlocker(e.undo, exists, inBin);
      if (b) {
        setWhy((m) => new Map(m).set(id, b));
        setStrip({ state: "done", title: `Não dá para refazer “${e.title}”`, errors: [{ path: "", message: b }] });
        return;
      }
      const undo = await again(e.undo);
      redoStack.current = redoStack.current.filter((x) => x !== id);
      setLogBoth((l) => push(l.map((x) => (x.id === id ? { ...x, undo, undone: false } : x)), entry(`Refeito: ${e.title}`, e.items)));
      setWhy((m) => { const n = new Map(m); n.delete(id); return n; });
      setStrip({ state: "done", title: "Refeito", sub: "Ctrl+Z desfaz", errors: [] });
    } catch (err) {
      setWhy((m) => new Map(m).set(id, errText(err)));
      setStrip({ state: "done", title: "Não deu para refazer", errors: [{ path: "", message: errText(err) }] });
    } finally { setUndoing(false); }
  };
  /** Ctrl+Y: o último que foi desfeito. */
  const redo = () => { const id = redoStack.current[redoStack.current.length - 1]; if (id != null) redoEntry(id); };

  /** Ctrl+Z: a mais nova que ainda tem o que desfazer. */
  const undo = () => { const e = lastUndoable(logRef.current); if (e) undoEntry(e.id); };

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
      if (items.some((i) => isVfs(i.path))) { setAsk({ kind: "vdelete", items }); return; }
      if (items.length === 1) doTrash([items[0].path]); else setAsk({ kind: "trash", items });
    },
    rename: (items: Item[]) => { if (items.length && !busy) setAsk({ kind: "rename", items }); },
    /** cria "Nova pasta" e já abre o renomear dela (Ctrl+Z manda para a Lixeira) */
    newFolder: async (dir: string) => {
      if (virtualOf(dir)) return;
      try {
        const p = await createFolder(dir);
        if (!isVfs(p)) record(`Pasta “${nameOf(p)}” criada`, { kind: "copy", made: [p] });
        onReveal(p);
        setAsk({ kind: "rename", items: [{ name: nameOf(p), path: p, kind: "folder", modified: "", mtime: 0, size: 0, isDir: true, ext: "" }] });
      } catch (e) { setStrip({ state: "done", title: "Não deu para criar a pasta", errors: [{ path: "", message: errText(e) }] }); }
    },
    extract: (it: Item) => { if (!busy) doExtract(it); },
    compress: (paths: string[]) => {
      if (paths.length && !busy) make(`Compactando ${paths.length === 1 ? nameOf(paths[0]) : plural(paths.length, "item", "itens")}`, 1, (job) => compress(job, paths), (out) => `Compactado em ${nameOf(out)}`);
    },
    /** aviso avulso na mesma faixa (com erro, fica até dispensar) */
    /** sem confirmar (quem chama já confirmou); Ctrl+Z desfaz; devolve o que saiu */
    trashNow: doTrash,
    notify: (title: string, error?: string) => setStrip({ state: "done", title, errors: error ? [{ path: "", message: error }] : [] }),
    /** registra no histórico o que outra parte do app fez (conversão): desfazer manda `made` para a Lixeira */
    recordMade: (title: string, made: string[]) => { if (made.length) record(title, { kind: "copy", made }); },
    sync,
    auto,
    undo,
    redo,
    openHistory: () => setHistOpen(true),
  };

  const ui = (
    <>
      {strip && <OpsStrip s={strip} onReveal={onReveal} onClose={() => setStrip(null)}
        onCancel={() => strip.state === "running" && cancelTransfer(strip.id)}
        onUndo={() => { const e = strip.state === "done" && strip.undo ? logRef.current.find((x) => x.undo === strip.undo) : undefined; if (e) undoEntry(e.id); }} />}
      <History open={histOpen} list={log} busy={busy} why={why} onUndo={undoEntry} onRedo={redoEntry} onClose={() => setHistOpen(false)}
        onReveal={(p) => { setHistOpen(false); onReveal(p); }} />
      <Dialog open={!!ask} onOpenChange={(o) => { if (!o) setAsk(null); }}>
        <DialogBackdrop className="scrim" />
        <DialogContent className="ask" initialFocus={ask?.kind === "rename" ? "#rn-0" : ask?.kind === "password" ? "#zip-pw" : "[data-primary]"}>
          {ask?.kind === "trash" && (
            <Confirm title={`Mandar ${formatCount(ask.items.length)} itens para a Lixeira?`}
              body={`${ask.items.slice(0, 3).map((i) => i.name).join(", ")}${ask.items.length > 3 ? ` e mais ${formatCount(ask.items.length - 3)}` : ""}. Dá para desfazer com Ctrl+Z ou pela Lixeira do Windows.`}
              action="Mandar para a Lixeira" onCancel={() => setAsk(null)} onOk={() => { setAsk(null); doTrash(ask.items.map((i) => i.path)); }} />
          )}
          {ask?.kind === "vdelete" && (
            <Confirm title={`Apagar de vez ${plural(ask.items.length, "item", "itens")}?`} body={confirmText(ask.items.map((i) => i.name), vfsScheme(ask.items[0].path)!)}
              action="Apagar de vez" onCancel={() => setAsk(null)} onOk={() => { setAsk(null); doVDelete(ask.items); }} />
          )}
          {ask?.kind === "move" && (
            <Confirm title={`Mover ${formatCount(ask.paths.length)} itens para ${nameOf(ask.dest)}?`}
              body={`Saem de ${dirOf(ask.paths[0])}. Dá para desfazer com Ctrl+Z.`}
              action="Mover" onCancel={() => setAsk(null)}
              onOk={() => { setAsk(null); run(`Movendo para ${nameOf(ask.dest)}`, ask.paths, ask.dest, "move").then((ok) => { if (ok) setClip((c) => (c?.paths === ask.paths ? null : c)); }); }} />
          )}
          {ask?.kind === "password" && <Password key={ask.item.path} name={ask.item.name} bad={ask.bad} onCancel={() => setAsk(null)} onOk={(pw) => { setAsk(null); doExtract(ask.item, pw); }} />}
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

/** Senha de um compactado: usada só nesta extração, não fica guardada. */
function Password({ name, bad, onOk, onCancel }: { name: string; bad: boolean; onOk: (pw: string) => void; onCancel: () => void }) {
  const [pw, setPw] = useState("");
  return (
    <form onSubmit={(e) => { e.preventDefault(); if (pw) onOk(pw); }}>
      <DialogTitle className="ask-t">“{name}” tem senha</DialogTitle>
      <label>Senha<input id="zip-pw" className="field" type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="off" /></label>
      <p className={`ask-err${bad ? " on" : ""}`} role="alert">{bad && "Senha incorreta. Tente de novo."}</p>
      <div className="ask-a"><button type="button" className="btn ghost" onClick={onCancel}>Cancelar</button><button type="submit" className="btn primary" disabled={!pw}>Extrair</button></div>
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
