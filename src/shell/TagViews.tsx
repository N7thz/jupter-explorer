// Etiquetas e buscas salvas na tela: bolinhas na lista/grade, submenu do clique direito e seções da lateral.
import { useState, useSyncExternalStore } from "react";
import { Check, ChevronRight, Pencil, Search, X } from "lucide-react";
import { MenuCheckboxItem, MenuItemIcon, MenuItemIndicator, MenuSub, MenuSubContent, MenuSubTrigger } from "@ui-sdk/react/menu";
import { savedPath, searches, tagPath, virtualOf } from "./saved";
import { type Color, colorByName, COLORS, HEX, nameOf, tags, tagsOf, withColor } from "./tags";
import { formatCount } from "./format";
import "./tags.css";

export const useTags = () => useSyncExternalStore(tags.subscribe, tags.get);
export const useSaved = () => useSyncExternalStore(searches.subscribe, searches.get);

const Dot = ({ c }: { c: Color }) => <i className="tdot" style={{ background: HEX[c] }} />;

export function TagDots({ path }: { path: string }) {
  const s = useTags();
  const cs = tagsOf(s, path);
  if (!cs.length) return null;
  return <span className="tagdots" title={cs.map((c) => nameOf(s, c)).join(", ")} aria-label={`Etiquetas: ${cs.map((c) => nameOf(s, c)).join(", ")}`}>{cs.map((c) => <Dot key={c} c={c} />)}</span>;
}

/** Migalha das pastas virtuais: bolinha + nome da etiqueta, lupa + nome da busca salva, no lugar do caminho cru. */
export function VirtualCrumb({ path }: { path: string }) {
  const s = useTags();
  const v = virtualOf(path)!;
  const c = v.kind === "etiqueta" ? colorByName(s, v.name) : undefined;
  const label = c ? nameOf(s, c) : v.name;
  return (
    <span className="crumb">
      <button className="vcrumb" title={v.kind === "etiqueta" ? `Itens com a etiqueta ${label}` : `Busca salva ${label}`}>
        {c ? <Dot c={c} /> : <Search size={14} strokeWidth={1.5} aria-hidden />}{label}
      </button>
    </span>
  );
}

/** Submenu "Etiquetas" do clique direito: liga/desliga a cor nos itens marcados. */
export function TagMenu({ items }: { items: { path: string; isDir: boolean }[] }) {
  const s = useTags();
  return (
    <MenuSub>
      <MenuSubTrigger className="mi"><MenuItemIcon><span className="tdots-ico">{COLORS.slice(0, 3).map((c) => <Dot key={c} c={c} />)}</span></MenuItemIcon>Etiquetas<ChevronRight className="more" size={14} strokeWidth={1.5} aria-hidden /></MenuSubTrigger>
      <MenuSubContent className="menu sub">
        {COLORS.map((c) => {
          const on = items.every((it) => tagsOf(s, it.path).includes(c));
          return (
            <MenuCheckboxItem key={c} value={c} className="mi" checked={on} closeOnSelect={false} onCheckedChange={() => tags.toggle(items, c)}>
              <MenuItemIcon><Dot c={c} /></MenuItemIcon>{nameOf(s, c)}<MenuItemIndicator className="more" keepMounted>{on && <Check size={14} strokeWidth={2} />}</MenuItemIndicator>
            </MenuCheckboxItem>
          );
        })}
      </MenuSubContent>
    </MenuSub>
  );
}

const I = { size: 16, strokeWidth: 1.5, "aria-hidden": true } as const;
const sameDir = (a: string, b: string) => a.replace(/\\+$/, "").toLowerCase() === b.replace(/\\+$/, "").toLowerCase();

/** Seções "Etiquetas" (cores em uso, com nome editável) e "Buscas salvas" da lateral. */
export function SideTags({ current, onGo }: { current: string; onGo: (path: string) => void }) {
  const s = useTags();
  const saved = useSaved();
  const [editing, setEditing] = useState<Color | null>(null);
  const used = COLORS.map((c) => [c, withColor(s, c).length] as const).filter(([, n]) => n > 0);

  return (
    <>
      {used.length > 0 && <div className="sec">Etiquetas</div>}
      {used.map(([c, n]) => editing === c ? (
        <form key={c} className="nav tagedit" onSubmit={(e) => { e.preventDefault(); tags.rename(c, new FormData(e.currentTarget).get("n") as string); setEditing(null); }}>
          <Dot c={c} />
          <input name="n" autoFocus defaultValue={nameOf(s, c)} aria-label={`Nome da etiqueta ${c}`} maxLength={40}
            onBlur={(e) => e.currentTarget.form?.requestSubmit()} onKeyDown={(e) => { if (e.key === "Escape") setEditing(null); }} />
        </form>
      ) : (
        <div key={c} className={`nav pin${sameDir(tagPath(c), current) ? " on" : ""}`}>
          <button className="go" title={`${formatCount(n)} ${n === 1 ? "item" : "itens"}`} onClick={() => onGo(tagPath(c))} onDoubleClick={() => setEditing(c)}>
            <Dot c={c} /><span>{nameOf(s, c)}</span>
          </button>
          <button className="unpin" aria-label={`Renomear a etiqueta ${nameOf(s, c)}`} title="Renomear" onClick={() => setEditing(c)}><Pencil size={12} strokeWidth={1.5} aria-hidden /></button>
        </div>
      ))}

      {saved.length > 0 && <div className="sec">Buscas salvas</div>}
      {saved.map((x) => (
        <div key={x.name} className={`nav pin${sameDir(savedPath(x.name), current) ? " on" : ""}`}>
          <button className="go" title={x.query} onClick={() => onGo(savedPath(x.name))}><Search {...I} /><span>{x.name}</span></button>
          <button className="unpin" aria-label={`Apagar a busca salva ${x.name}`} title="Apagar a busca salva" onClick={() => searches.remove(x.name)}><X size={12} strokeWidth={1.5} aria-hidden /></button>
        </div>
      ))}
    </>
  );
}
