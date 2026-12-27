// Espaços de trabalho no Ctrl+K: salvar as abas de agora com nome, abrir e apagar.
import { useState } from "react";
import { Dialog, DialogBackdrop, DialogContent, DialogTitle } from "@ui-sdk/react/dialog";
import type { SearchCommand } from "./Search";
import { usePref } from "./store";
import { drop, has, put, type Space } from "./workspaces";

const KW = "espaço de trabalho workspace abas conjunto";

export function useWorkspaces(now: () => Omit<Space, "name">, open: (s: Omit<Space, "name">) => void, notify: (title: string) => void) {
  const [list, setList] = usePref<Space[]>("workspaces", []);
  const [name, setName] = useState<string | null>(null);
  /** abas de antes de abrir um espaço, para dar para voltar */
  const [before, setBefore] = useState<Omit<Space, "name"> | null>(null);
  const go = (s: Omit<Space, "name">, title: string) => { setBefore(now()); open(s); notify(title); };
  const exists = name != null && has(list, name);

  const commands: SearchCommand[] = [
    { id: "ws-save", label: "Salvar espaço de trabalho…", keywords: `${KW} guardar`, run: () => setName("") },
    ...list.map((s) => ({ id: `ws-open-${s.name}`, label: `Abrir espaço: ${s.name}`, keywords: KW, hint: `${s.tabs.paths.length} ${s.tabs.paths.length === 1 ? "aba" : "abas"}`, run: () => go(s, `Espaço “${s.name}” aberto. No Ctrl+K, “Voltar às abas de antes” desfaz.`) })),
    ...(before ? [{ id: "ws-back", label: "Voltar às abas de antes", keywords: KW, run: () => go(before, "Abas de antes de volta") }] : []),
    ...list.map((s) => ({ id: `ws-del-${s.name}`, label: `Esquecer espaço: ${s.name}`, keywords: `${KW} apagar remover`, run: () => { setList((l) => drop(l, s.name)); notify(`Espaço “${s.name}” esquecido. As pastas continuam onde estão.`); } })),
  ];

  const ui = (
    <Dialog open={name != null} onOpenChange={(o) => { if (!o) setName(null); }}>
      <DialogBackdrop className="scrim" />
      <DialogContent className="ask" initialFocus="#ws-name">
        <form onSubmit={(e) => {
          e.preventDefault();
          if (!name?.trim()) return;
          setList((l) => put(l, { name, ...now() }));
          setName(null);
          notify(`Espaço “${name.trim()}” salvo. Abra pelo Ctrl+K.`);
        }}>
          <DialogTitle className="ask-t">Salvar espaço de trabalho</DialogTitle>
          <p className="ask-b">Guarda as abas abertas e o segundo painel, se estiver ligado.</p>
          <label>Nome<input id="ws-name" className="field" value={name ?? ""} onChange={(e) => setName(e.target.value)} maxLength={60} autoComplete="off" /></label>
          <p className={`ask-err${exists ? " on" : ""}`} role="status">{exists && "Já existe um espaço com esse nome: ele será substituído."}</p>
          <div className="ask-a"><button type="button" className="btn ghost" onClick={() => setName(null)}>Cancelar</button><button type="submit" className="btn primary" disabled={!name?.trim()}>{exists ? "Substituir" : "Salvar"}</button></div>
        </form>
      </DialogContent>
    </Dialog>
  );
  return { commands, ui };
}
