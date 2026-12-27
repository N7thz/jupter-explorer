/** Regras automáticas: a seção das Configurações e quem move os arquivos novos. */
import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { watchInbox } from "../api/compare";
import { pickFolder } from "../api/content";
import { listDir } from "../api/fs";
import { foldersOf, matches, type Rule, ruleFor, ruleProblem } from "./rules-logic";
import { Switch as SdkSwitch, SwitchThumb } from "@ui-sdk/react/switch";
import { usePref } from "./store";
import { isMainWindow } from "./windows";
import "./productivity.css";

const useRules = () => usePref<Rule[]>("rules", []);
const nameOf = (p: string) => p.replace(/\\+$/, "").split("\\").pop() || p;

/** Move o que chega, só na janela principal (senão cada janela moveria o mesmo arquivo). `move` devolve onde o arquivo ficou. */
export function useAutoRules(move: (path: string, dest: string, title: string) => Promise<string | null>, notify: (title: string, error?: string) => void) {
  const [list] = useRules();
  const live = useRef({ list, move });
  live.current = { list, move };
  // o que uma regra já moveu: desfeito com Ctrl+Z, o arquivo volta para a pasta e não pode ser movido de novo
  const seen = useRef(new Set<string>());
  const folders = foldersOf(list);
  useEffect(() => {
    if (!isMainWindow) return;
    watchInbox(folders).then((bad) => { if (bad.length) notify("Regra automática parada", `Não dá para acompanhar ${bad.join(", ")}: a pasta existe?`); }).catch(() => {});
  }, [JSON.stringify(folders)]);
  useEffect(() => {
    if (!isMainWindow) return;
    const un = listen<{ path: string; modified: number }>("new-file", async ({ payload: { path, modified } }) => {
      const key = (p: string) => `${p.toLowerCase()}|${modified}`;
      const r = ruleFor(live.current.list, path);
      if (!r || seen.current.has(key(path))) return;
      seen.current.add(key(path));
      const to = await live.current.move(path, r.dest, `Regra: ${nameOf(path)} foi para ${nameOf(r.dest)}`);
      if (to) seen.current.add(key(to)); // o destino pode ser a pasta de outra regra
    });
    return () => { un.then((f) => f()); };
  }, []);
}

const EMPTY: Rule = { id: "", on: true, folder: "", exts: "", text: "", dest: "" };

export function RulesSection({ onApply }: { onApply: (paths: string[], dest: string) => void }) {
  const [list, setList] = useRules();
  const [form, setForm] = useState<Rule>(EMPTY);
  const [tried, setTried] = useState(false);
  const [msg, setMsg] = useState("");
  const problem = ruleProblem(form);
  const save = (e: React.FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (problem) return;
    const r = { ...form, id: form.id || String(Date.now()), folder: form.folder.trim(), dest: form.dest.trim() };
    setList((l) => (l.some((x) => x.id === r.id) ? l.map((x) => (x.id === r.id ? r : x)) : [...l, r]));
    setForm(EMPTY); setTried(false);
  };
  const apply = async (r: Rule) => {
    setMsg("");
    try {
      const paths = (await listDir(r.folder)).filter((e) => !e.isDir && matches(r, e.path)).map((e) => e.path);
      if (paths.length) onApply(paths, r.dest); else setMsg(`Nenhum arquivo em ${nameOf(r.folder)} casa com essa regra.`);
    } catch (e) { setMsg(String(e)); }
  };
  const folder = (k: "folder" | "dest", label: string, placeholder: string) => (
    <label>{label}
      <span className="sy-pick">
        <input className="field mono" value={form[k]} placeholder={placeholder} onChange={(e) => setForm({ ...form, [k]: e.target.value })} spellCheck={false} />
        <button type="button" className="btn" onClick={() => pickFolder().then((v) => { if (v) setForm((f) => ({ ...f, [k]: v })); }).catch(() => {})}>Escolher…</button>
      </span>
    </label>
  );
  return (
    <section>
      <h3>Regras automáticas</h3>
      <p className="set-note">Arquivo novo numa pasta é movido para outra enquanto o Jupter está aberto. Fica no histórico, e Ctrl+Z desfaz. Vale a primeira regra que casar.</p>
      {list.length > 0 && (
        <ul className="acts-list">
          {list.map((r) => (
            <li key={r.id} className="set-row">
              <span className="set-l">{r.exts}{r.text.trim() && ` com “${r.text.trim()}”`}<small className="mono" title={`${r.folder} → ${r.dest}`}>{r.folder} → {r.dest}</small></span>
              <span className="keys-b">
                <button className="btn ghost" title="Move os arquivos que já estão na pasta" onClick={() => apply(r)}>Aplicar agora</button>
                <button className="btn ghost" onClick={() => { setForm(r); setTried(false); }}>Editar</button>
                <button className="btn ghost" onClick={() => { setList((l) => l.filter((x) => x.id !== r.id)); if (form.id === r.id) setForm(EMPTY); }}>Remover</button>
                <SdkSwitch className="sw" checked={r.on} aria-label={`Regra de ${r.folder} ligada`} onCheckedChange={(on) => setList((l) => l.map((x) => (x.id === r.id ? { ...x, on } : x)))}><SwitchThumb className="sw-thumb" /></SdkSwitch>
              </span>
            </li>
          ))}
        </ul>
      )}
      {msg && <p className="set-note" role="status">{msg}</p>}
      <form className="acts-form" onSubmit={save}>
        {folder("folder", "Quando um arquivo novo aparecer em", "C:\\Users\\você\\Downloads")}
        <div className="row2">
          <label>Extensões<input className="field" value={form.exts} placeholder="pdf, docx · * todas" onChange={(e) => setForm({ ...form, exts: e.target.value })} spellCheck={false} /></label>
          <label>Nome contém (opcional)<input className="field" value={form.text} placeholder="orçamento" onChange={(e) => setForm({ ...form, text: e.target.value })} spellCheck={false} /></label>
        </div>
        {folder("dest", "Mover para", "D:\\Documentos")}
        <p className={`ask-err${tried && problem ? " on" : ""}`} role="alert">{tried ? problem : ""}</p>
        <div className="acts-a">
          {form.id && <button type="button" className="btn ghost" onClick={() => { setForm(EMPTY); setTried(false); }}>Cancelar</button>}
          <button className="btn" type="submit">{form.id ? "Salvar regra" : "Adicionar regra"}</button>
        </div>
      </form>
    </section>
  );
}
