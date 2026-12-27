import { isVfs } from "./vfs";
import { useState } from "react";
import { Dialog, DialogBackdrop, DialogContent, DialogTitle } from "@ui-sdk/react/dialog";
import { listDir } from "../api/fs";
import { fileInfo } from "../api/preview";
import { formatDate } from "./folder";
import { formatCount, formatSize } from "./format";
import { Check } from "./controls";
import "./organize.css";

export type Choice = "replace" | "skip" | "both" | "merge";
/** `merge`: as duas são pastas, dá para juntar o conteúdo */
export type Conflict = { src: string; dst: string; name: string; isDir: boolean; merge: boolean; srcSize: number; srcTime: number | null; dstSize: number; dstTime: number | null };

const nameOf = (p: string) => p.split(/[\\/]/).pop() ?? p;
const dirOf = (p: string) => p.slice(0, Math.max(p.lastIndexOf("\\"), p.lastIndexOf("/"))) || p;
const same = (a: string, b: string) => a.replace(/\\+$/, "").toLowerCase() === b.replace(/\\+$/, "").toLowerCase();

/** Itens que já têm um homônimo em `dest`. Copiar para a própria pasta não conta: vira "nome (2)" como sempre. */
export async function findConflicts(paths: string[], dest: string): Promise<Conflict[]> {
  const there = new Map((await listDir(dest)).map((e) => [e.name.toLowerCase(), e]));
  const out: Conflict[] = [];
  for (const src of paths) {
    const d = there.get(nameOf(src).toLowerCase());
    if (!d || same(dirOf(src), dest)) continue;
    const s = await fileInfo(src).catch(() => null);
    // file_info não diz se é pasta: só pasta se deixa listar
    const merge = d.isDir && (await listDir(src).then(() => true, () => false));
    out.push({ src, dst: d.path, name: d.name, isDir: d.isDir, merge, srcSize: s?.size ?? 0, srcTime: s?.modified ?? null, dstSize: d.size, dstTime: d.modified });
  }
  return out;
}

/** Pergunta, conflito por conflito, o que fazer; "aplicar a todos" responde os restantes. null = cancelou. */
export function ConflictDialog({ list, dest, onDone }: { list: Conflict[]; dest: string; onDone: (c: Map<string, Choice> | null) => void }) {
  const [i, setI] = useState(0);
  const [all, setAll] = useState(false);
  const [picked] = useState(() => new Map<string, Choice>());
  const c = list[i];
  const pick = (ch: Choice) => {
    // "Mesclar" em todos vale só para pasta com pasta; os arquivos continuam perguntando
    for (const x of all ? list.slice(i) : [c]) if (ch !== "merge" || x.merge) picked.set(x.src, ch);
    const next = list.findIndex((x, k) => k > i && !picked.has(x.src));
    if (next < 0) onDone(picked); else { setI(next); setAll(false); }
  };
  // aparelho e servidor não têm Lixeira: lá nada é substituído
  const noTrash = isVfs(dest);
  const rest = list.filter((x, k) => k > i && !picked.has(x.src)).length;
  const side = (label: string, size: number, time: number | null, newer: boolean) => (
    <div className="cf-side">
      <span className="cf-l">{label}</span>
      <span>{c.isDir ? "Pasta" : formatSize(size)}</span>
      <span className={newer ? "cf-new" : ""}>{formatDate(time)}{newer ? " · mais recente" : ""}</span>
    </div>
  );
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onDone(null); }}>
      <DialogBackdrop className="scrim" />
      <DialogContent className="ask cf" initialFocus="[data-primary]">
        <DialogTitle className="ask-t">Já existe “{c.name}” em {nameOf(dest) || dest}</DialogTitle>
        {list.length > 1 && <p className="ask-b">Conflito {formatCount(i + 1)} de {formatCount(list.length)}</p>}
        <div className="cf-sides">
          {side("O que chega", c.srcSize, c.srcTime, (c.srcTime ?? 0) > (c.dstTime ?? 0))}
          {side("O que já está lá", c.dstSize, c.dstTime, (c.dstTime ?? 0) > (c.srcTime ?? 0))}
        </div>
        {rest > 0 && (
          <label className="cf-all"><Check checked={all} onChange={setAll} />Fazer o mesmo nos outros {formatCount(rest)} {rest === 1 ? "conflito" : "conflitos"}</label>
        )}
        <p className="ask-b cf-hint">{c.merge ? "Mesclar junta o conteúdo das duas pastas; arquivos repetidos perguntam de novo. " : ""}{noTrash ? "Aqui não há Lixeira, então o antigo não é substituído. Manter os dois dá outro nome ao que chega." : "Substituir manda o antigo para a Lixeira; Ctrl+Z traz de volta."}</p>
        <div className="ask-a">
          <button className="btn ghost" onClick={() => onDone(null)}>Cancelar</button>
          <button className="btn ghost" onClick={() => pick("skip")}>Pular</button>
          <button className={`btn ${noTrash && !c.merge ? "primary" : "ghost"}`} data-primary={noTrash && !c.merge ? "" : undefined} onClick={() => pick("both")}>Manter os dois</button>
          {c.merge && !noTrash && <button className="btn ghost" onClick={() => pick("replace")}>Substituir</button>}
          {(c.merge || !noTrash) && <button className="btn primary" data-primary onClick={() => pick(c.merge ? "merge" : "replace")}>{c.merge ? "Mesclar" : "Substituir"}</button>}
        </div>
      </DialogContent>
    </Dialog>
  );
}
