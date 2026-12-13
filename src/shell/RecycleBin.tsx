import { useEffect, useMemo, useState } from "react";
import { Dialog, DialogBackdrop, DialogContent, DialogTitle } from "@ui-sdk/react/dialog";
import { LoaderCircle } from "lucide-react";
import { type RecycleItem, recycleList, recyclePurge, recycleRestore } from "../api/organize";
import { formatDate, kindOf } from "./folder";
import { formatCount, formatSize } from "./format";
import { KindIcon } from "./icons";
import "./organize.css";

const extOfName = (n: string) => (n.includes(".") ? n.split(".").pop()!.toLowerCase() : "");
const dirOf = (p: string) => p.slice(0, p.lastIndexOf("\\")) || p;

/** A Lixeira do Windows: restaurar (volta para a pasta de origem) e apagar de vez (pede confirmação). */
export function RecycleBin({ open, onClose, onReveal }: { open: boolean; onClose: () => void; onReveal: (path: string) => void }) {
  const [list, setList] = useState<RecycleItem[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [marked, setMarked] = useState<Set<string>>(new Set());
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);

  const reload = () => recycleList()
    .then((l) => { setList(l.sort((a, b) => b.deleted - a.deleted)); setMarked(new Set()); })
    .catch((e) => setErr(String(e)));
  useEffect(() => { if (open) { setList(null); setErr(null); setConfirm(false); reload(); } }, [open]);

  const chosen = useMemo(() => (list ?? []).filter((it) => marked.has(it.id)), [list, marked]);
  const toggle = (id: string) => setMarked((m) => { const n = new Set(m); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const act = async (f: () => Promise<void>, after?: () => void) => {
    setBusy(true); setErr(null);
    try { await f(); after?.(); } catch (e) { setErr(String(e)); }
    setBusy(false); setConfirm(false);
    reload();
  };
  const restore = () => act(() => recycleRestore(chosen.map((i) => i.id)), () => { if (chosen.length === 1) onReveal(chosen[0].original); });
  const purge = () => act(() => recyclePurge(chosen.map((i) => i.id)));
  const all = list && list.length > 0 && marked.size === list.length;
  const n = chosen.length;

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogBackdrop className="scrim" />
      <DialogContent className="ask rb">
        {confirm ? (
          <>
            <DialogTitle className="ask-t">Apagar de vez {n === 1 ? `“${chosen[0].name}”` : `${formatCount(n)} itens`}?</DialogTitle>
            <p className="ask-b">Isto não tem volta: nem Ctrl+Z nem a Lixeira trazem de novo.</p>
            <div className="ask-a">
              <button className="btn ghost" onClick={() => setConfirm(false)}>Cancelar</button>
              <button className="btn primary danger" data-primary disabled={busy} onClick={purge}>Apagar de vez</button>
            </div>
          </>
        ) : (
          <>
            <DialogTitle className="ask-t">Lixeira{list ? ` · ${formatCount(list.length)} ${list.length === 1 ? "item" : "itens"}` : ""}</DialogTitle>
            <div className="rb-list" role="listbox" aria-label="Itens na Lixeira" aria-multiselectable>
              {list === null && !err ? <div className="rb-empty"><LoaderCircle className="spin" size={18} aria-hidden /> Lendo a Lixeira…</div>
                : list?.length === 0 ? <div className="rb-empty">A Lixeira está vazia.</div>
                : list && <>
                  <div className="rb-row head">
                    <input type="checkbox" aria-label="Marcar todos" checked={!!all} onChange={() => setMarked(all ? new Set() : new Set(list.map((i) => i.id)))} />
                    <span>Nome</span><span>Estava em</span><span>Apagado</span><span className="num">Tamanho</span>
                  </div>
                  {list.map((it) => (
                    <div key={it.id} className={`rb-row${marked.has(it.id) ? " sel" : ""}`} role="option" aria-selected={marked.has(it.id)} onClick={() => toggle(it.id)}>
                      <input type="checkbox" checked={marked.has(it.id)} onChange={() => toggle(it.id)} onClick={(e) => e.stopPropagation()} aria-label={it.name} />
                      <span title={it.name} style={{ display: "flex", gap: 8, alignItems: "center" }}><KindIcon kind={kindOf(it.isDir, extOfName(it.name))} />{it.name}</span>
                      <span title={dirOf(it.original)}>{dirOf(it.original)}</span>
                      <span>{formatDate(it.deleted)}</span>
                      <span className="num">{it.size == null ? "" : formatSize(it.size)}</span>
                    </div>
                  ))}
                </>}
            </div>
            <p className={`ask-err${err ? " on" : ""}`} role="alert">{err}</p>
            <div className="ask-a">
              <button className="btn ghost" onClick={onClose}>Fechar</button>
              <button className="btn ghost" disabled={!n || busy} onClick={() => setConfirm(true)}>Apagar de vez{n ? ` (${formatCount(n)})` : ""}</button>
              <button className="btn primary" disabled={!n || busy} onClick={restore}>Restaurar{n ? ` (${formatCount(n)})` : ""}</button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
