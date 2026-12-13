import { useEffect, useMemo, useRef, useState } from "react";
import { DialogTitle } from "@ui-sdk/react/dialog";
import { itemProps } from "../api/organize";
import type { Item } from "./folder";
import { formatCount } from "./format";
import { applyRule, batchProblem, type Case, DATE_FORMATS, formatDate, nameProblem, repeated, type Rule, ruleProblem } from "./renameRule";
import { Scroll } from "./Scroll";
import { Check, Seg } from "./controls";
import "./productivity.css";

type Mode = Rule["mode"];
const MODES: [Mode, string][] = [["replace", "Substituir"], ["number", "Numerar"], ["date", "Data"], ["case", "Maiúsculas"]];
const CASES: [Case, string][] = [["upper", "MAIÚSCULAS"], ["lower", "minúsculas"], ["title", "Cada Palavra"]];
const FRESH: Record<Mode, Rule> = {
  replace: { mode: "replace", find: "", with: "" },
  number: { mode: "number", base: "", start: 1 },
  date: { mode: "date", format: DATE_FORMATS[0], keep: false },
  case: { mode: "case", to: "lower" },
};
const SAMPLE = new Date(2024, 4, 31, 14, 5, 9).getTime();

/** Renomear um item, ou vários com uma regra e prévia ao vivo. */
export function Rename({ items, onOk, onCancel }: { items: Item[]; onOk: (pairs: { path: string; name: string }[]) => void; onCancel: () => void }) {
  const one = items.length === 1 ? items[0] : undefined;
  const [name, setName] = useState(one?.name ?? "");
  const [rule, setRule] = useState<Rule>(FRESH.replace);
  const [dates, setDates] = useState<number[] | null>(null);
  const input = useRef<HTMLInputElement>(null);
  // no nome único, seleciona só a parte antes da extensão, como no Explorer
  useEffect(() => {
    const el = input.current;
    if (!el || !one) return;
    const dot = one.isDir ? -1 : one.name.lastIndexOf(".");
    requestAnimationFrame(() => el.setSelectionRange(0, dot > 0 ? dot : one.name.length));
  }, []);
  // data da foto (EXIF) só quando pedirem; sem ela, a de modificação
  useEffect(() => {
    if (rule.mode !== "date" || dates) return;
    itemProps(items.map((i) => i.path))
      .then((ps) => setDates(items.map((it, i) => ps[i]?.taken ?? it.mtime)))
      .catch(() => setDates(items.map((it) => it.mtime)));
  }, [rule.mode]);

  const names = useMemo(() => (one ? [name] : applyRule(items, rule, dates ?? [])), [one, name, items, rule, dates]);
  const dup = useMemo(() => repeated(names), [names]);
  const loading = rule.mode === "date" && !dates;
  const bad = one ? null : ruleProblem(rule);
  const problem = bad ?? (one ? nameProblem(name) : batchProblem(names));
  const changed = names.some((n, i) => n !== items[i].name);
  const ok = !problem && changed && !loading;
  const submit = (e: React.FormEvent) => { e.preventDefault(); if (ok) onOk(items.map((it, i) => ({ path: it.path, name: names[i] }))); };

  return (
    <form onSubmit={submit}>
      <DialogTitle className="ask-t">{one ? "Renomear" : `Renomear ${formatCount(items.length)} itens`}</DialogTitle>
      {one ? (
        <input id="rn-0" ref={input} className="field" value={name} onChange={(e) => setName(e.target.value)} spellCheck={false} aria-label="Nome novo" />
      ) : (
        <>
          <Seg label="Como renomear" value={rule.mode} options={MODES} onChange={(m) => setRule(FRESH[m])} />
          {rule.mode === "replace" && <>
            <div className="row2">
              <label>Procurar<input id="rn-0" className="field" value={rule.find} placeholder={rule.regex ? "IMG_(\\d+)" : ""} onChange={(e) => setRule({ ...rule, find: e.target.value })} spellCheck={false} /></label>
              <label>Trocar por<input className="field" value={rule.with} placeholder={rule.regex ? "Foto $1" : ""} onChange={(e) => setRule({ ...rule, with: e.target.value })} spellCheck={false} /></label>
            </div>
            <label className="rn-opt"><Check checked={!!rule.regex} onChange={(on) => setRule({ ...rule, regex: on })} />Expressão regular<small>$1, $2… trazem os grupos entre parênteses</small></label>
          </>}
          {rule.mode === "number" && (
            <div className="row3">
              <label>Nome<input id="rn-0" className="field" value={rule.base} placeholder="Viagem" onChange={(e) => setRule({ ...rule, base: e.target.value })} spellCheck={false} /></label>
              <label>Começa em<input className="field" type="number" min={0} value={rule.start} onChange={(e) => setRule({ ...rule, start: Math.max(0, Number(e.target.value) || 0) })} /></label>
              <label>Dígitos<input className="field" type="number" min={1} max={9} value={rule.digits ?? ""} placeholder="auto"
                onChange={(e) => setRule({ ...rule, digits: e.target.value ? Math.min(9, Math.max(1, Number(e.target.value) || 1)) : undefined })} /></label>
            </div>
          )}
          {rule.mode === "date" && <>
            <div className="rn-chips" role="radiogroup" aria-label="Formato da data">
              {DATE_FORMATS.map((f) => (
                <button type="button" key={f} role="radio" aria-checked={rule.format === f} className={`chip${rule.format === f ? " on" : ""}`}
                  onClick={() => setRule({ ...rule, format: f })} title={f}>{formatDate(SAMPLE, f)}</button>
              ))}
            </div>
            <label className="rn-opt"><Check checked={rule.keep} onChange={(on) => setRule({ ...rule, keep: on })} />Manter o nome atual depois da data
              <small>Data da foto (EXIF); sem ela, a de modificação</small></label>
          </>}
          {rule.mode === "case" && <Seg label="Maiúsculas e minúsculas" value={rule.to} options={CASES} onChange={(to) => setRule({ ...rule, to })} />}
          <Scroll area="rn-sa" className="rn-prev" aria-label="Prévia dos nomes" role="list">
            {loading ? <div role="listitem" className="more">Lendo as datas…</div>
              : items.map((it, i) => (
                <div role="listitem" key={it.path} className={dup.has(i) ? "dup" : undefined} title={dup.has(i) ? "Nome repetido" : undefined}>
                  <span className="old">{it.name}</span><span className="arr">→</span><span>{names[i]}</span>
                </div>
              ))}
          </Scroll>
        </>
      )}
      <p className={`ask-err${problem && (changed || bad) ? " on" : ""}`} role="alert">{changed || bad ? problem : ""}</p>
      <div className="ask-a"><button type="button" className="btn ghost" onClick={onCancel}>Cancelar</button><button className="btn primary" type="submit" disabled={!ok}>Renomear</button></div>
    </form>
  );
}
