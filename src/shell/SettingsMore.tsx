/** Seções "Atalhos" e "Ações personalizadas" das Configurações. */
import { useEffect, useState } from "react";
import { type Action, actionProblem, useActions } from "./actions";
import { assign, bindingOf, comboOf, conflictOf, type Custom, KEYS, type KeyId, showCombo } from "./keys";
import { usePref } from "./store";
import "./productivity.css";

type Pending = { id: KeyId; combo: string; other: string };

export function ShortcutsSection() {
  const [custom, setCustom] = usePref<Custom>("keys", {});
  const [rec, setRec] = useState<KeyId | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [err, setErr] = useState<string | null>(null);

  // gravando: a próxima tecla vira o atalho; na captura, antes dos atalhos da janela
  useEffect(() => {
    if (!rec) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.key === "Escape" && !e.ctrlKey && !e.altKey && !e.shiftKey) { setRec(null); return; }
      const c = comboOf(e);
      if (!c) return;
      if (c.split("+").pop()!.length === 1 && !e.ctrlKey && !e.altKey) { setErr("Letras, números e símbolos precisam de Ctrl ou Alt (senão disparam enquanto você digita)."); return; }
      setRec(null); setErr(null);
      const other = conflictOf(rec, c, custom);
      if (other) setPending({ id: rec, combo: c, other: other.label });
      else setCustom(assign(rec, c, custom));
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [rec, custom]);

  const reset = (id?: KeyId) => { setPending(null); setCustom(id ? Object.fromEntries(Object.entries(custom).filter(([k]) => k !== id)) : {}); };

  return (
    <section>
      <h3>Atalhos</h3>
      <ul className="keys">
        {KEYS.map((k) => {
          const b = bindingOf(k.id, custom);
          const recording = rec === k.id;
          return (
            <li key={k.id} className="set-row">
              <span className="set-l">{k.label}{"scope" in k && <small>Com dois painéis</small>}</span>
              <span className="keys-b">
                {recording ? <span className="keys-rec" role="status">Aperte a combinação… Esc cancela</span>
                  : b.length ? b.map((c) => <kbd key={c} className="kbd">{showCombo(c)}</kbd>) : <span className="keys-none">Sem atalho</span>}
                <button className="btn ghost" aria-label={`Mudar o atalho de ${k.label}`} onClick={() => { setErr(null); setPending(null); setRec(recording ? null : k.id); }}>{recording ? "Cancelar" : "Mudar"}</button>
                {custom[k.id] && !recording && <button className="btn ghost" aria-label={`Restaurar o atalho de ${k.label}`} onClick={() => reset(k.id)}>Restaurar</button>}
              </span>
              {pending?.id === k.id && (
                <span className="keys-warn" role="alert">
                  {showCombo(pending.combo)} já é de “{pending.other}”. Trocar tira de lá.
                  <button className="btn ghost" onClick={() => setPending(null)}>Cancelar</button>
                  <button className="btn primary" onClick={() => { setCustom(assign(pending.id, pending.combo, custom)); setPending(null); }}>Trocar</button>
                </span>
              )}
              {recording && err && <span className="keys-warn" role="alert">{err}</span>}
            </li>
          );
        })}
      </ul>
      <div className="set-row">
        <span className="set-l"><small>Setas, Enter, Espaço, Backspace e Esc da lista ficam fixos.</small></span>
        <button className="btn" disabled={!Object.keys(custom).length} onClick={() => reset()}>Restaurar todos</button>
      </div>
    </section>
  );
}

const EMPTY: Action = { id: "", name: "", exts: "", cmd: "" };

export function ActionsSection() {
  const [list, setList] = useActions();
  const [form, setForm] = useState<Action>(EMPTY);
  const [tried, setTried] = useState(false);
  const problem = actionProblem(form);
  const save = (e: React.FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (problem) return;
    const a = { ...form, id: form.id || String(Date.now()) };
    setList((l) => (l.some((x) => x.id === a.id) ? l.map((x) => (x.id === a.id ? a : x)) : [...l, a]));
    setForm(EMPTY); setTried(false);
  };

  return (
    <section>
      <h3>Ações personalizadas</h3>
      {list.length > 0 && (
        <ul className="acts-list">
          {list.map((a) => (
            <li key={a.id} className="set-row">
              <span className="set-l">{a.name}<small className="mono">{a.exts} · {a.cmd}</small></span>
              <span className="keys-b">
                <button className="btn ghost" onClick={() => { setForm(a); setTried(false); }}>Editar</button>
                <button className="btn ghost" onClick={() => { setList((l) => l.filter((x) => x.id !== a.id)); if (form.id === a.id) setForm(EMPTY); }}>Remover</button>
              </span>
            </li>
          ))}
        </ul>
      )}
      <form className="acts-form" onSubmit={save}>
        <div className="row2">
          <label>Nome no menu<input className="field" value={form.name} placeholder="Abrir no GIMP" onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
          <label>Extensões<input className="field" value={form.exts} placeholder="jpg, png · * todas · pasta" onChange={(e) => setForm({ ...form, exts: e.target.value })} spellCheck={false} /></label>
        </div>
        <label>Comando<input className="field mono" value={form.cmd} placeholder={'"C:\\Program Files\\GIMP 2\\bin\\gimp.exe" "%f"'} onChange={(e) => setForm({ ...form, cmd: e.target.value })} spellCheck={false} /></label>
        <p className="set-note">%f é o arquivo e %d a pasta dele; cada um vai como um argumento só. O programa roda direto, sem passar pelo prompt de comando.</p>
        <p className={`ask-err${tried && problem ? " on" : ""}`} role="alert">{tried ? problem : ""}</p>
        <div className="acts-a">
          {form.id && <button type="button" className="btn ghost" onClick={() => { setForm(EMPTY); setTried(false); }}>Cancelar</button>}
          <button className="btn" type="submit">{form.id ? "Salvar ação" : "Adicionar ação"}</button>
        </div>
      </form>
    </section>
  );
}
