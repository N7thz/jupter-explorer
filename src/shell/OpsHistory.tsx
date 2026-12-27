import { Dialog, DialogBackdrop, DialogContent, DialogTitle } from "@ui-sdk/react/dialog";
import { Redo2, Undo2 } from "lucide-react";
import { formatCount } from "./format";
import type { Entry } from "./history";
import { hint } from "./keys";
import { Scroll } from "./Scroll";
import "./productivity.css";

const nameOf = (p: string) => p.split("\\").pop() || p;
const time = (ms: number) => {
  const d = new Date(ms);
  const hm = d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  return d.toDateString() === new Date().toDateString() ? hm : `${d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" })} ${hm}`;
};

/** Últimas operações, da mais nova para a mais velha, com Desfazer em cada uma que ainda dá. `why` guarda o motivo de não ter dado. */
export function History({ open, list, busy, why, onUndo, onRedo, onReveal, onClose }: {
  open: boolean; list: Entry[]; busy: boolean; why: Map<number, string>;
  onUndo: (id: number) => void; onRedo: (id: number) => void; onReveal: (p: string) => void; onClose: () => void;
}) {
  const rows = [...list].reverse();
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogBackdrop className="scrim" />
      <DialogContent className="ask hist">
        <DialogTitle className="ask-t">Histórico de operações</DialogTitle>
        <p className="ask-b hist-sub">Até as últimas 50 desta sessão. {hint("undo") ?? "Ctrl+Z"} desfaz a mais nova; {hint("redo") ?? "Refazer"} refaz.</p>
        <Scroll area="hist-sa" className="hist-list" role="list" aria-label="Operações">
          {!rows.length ? <div className="rb-empty">Nada feito ainda: copiar, mover, renomear, mandar para a Lixeira, converter e extrair aparecem aqui.</div>
            : rows.map((e) => {
              const first = e.items.slice(0, 3);
              return (
                <div key={e.id} role="listitem" className={`hist-row${e.undone ? " undone" : ""}`}>
                  <time className="hist-t" dateTime={new Date(e.at).toISOString()}>{time(e.at)}</time>
                  <div className="hist-main">
                    <span className="hist-title">{e.title}</span>
                    {first.length > 0 && (
                      <span className="hist-items">
                        {first.map((p, i) => <span key={p + i}>{i > 0 && ", "}<button className="lnk" title={p} onClick={() => onReveal(p)}>{nameOf(p)}</button></span>)}
                        {e.items.length > 3 && ` e mais ${formatCount(e.items.length - 3)}`}
                      </span>
                    )}
                    {why.get(e.id) && <span className="hist-why" role="alert">{why.get(e.id)}</span>}
                  </div>
                  {e.undone ? <button className="btn ghost" disabled={busy} onClick={() => onRedo(e.id)}><Redo2 size={14} aria-hidden />Refazer</button>
                    : e.undo ? <button className="btn ghost" disabled={busy} onClick={() => onUndo(e.id)}><Undo2 size={14} aria-hidden />Desfazer</button>
                      : <span className="hist-tag">Sem desfazer</span>}
                </div>
              );
            })}
        </Scroll>
        <div className="ask-a"><button className="btn ghost" onClick={onClose}>Fechar</button></div>
      </DialogContent>
    </Dialog>
  );
}
