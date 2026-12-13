import { useEffect, useMemo, useRef, useState } from "react";
import { Check, Columns3 } from "lucide-react";
import { Menu, MenuCheckboxItem, MenuContent, MenuGroup, MenuGroupLabel, MenuItemIndicator, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuTrigger } from "@ui-sdk/react/menu";
import { itemProps, type Props } from "../api/organize";
import { formatDate, type SortCol } from "./folder";
import { GROUP_LABEL, type GroupBy } from "./groups";
import { formatDuration } from "./preview/parse";
import { usePref } from "./store";
import "./organize.css";

export type ColId = "modified" | "created" | "kind" | "dims" | "duration" | "size";
type Col = { id: ColId; label: string; width: number; sort?: SortCol; extra?: boolean };
/** colunas depois do Nome, na ordem em que aparecem */
export const COLUMNS: Col[] = [
  { id: "modified", label: "Modificado", width: 132, sort: "modified" },
  { id: "created", label: "Criado", width: 132, sort: "created", extra: true },
  { id: "kind", label: "Tipo", width: 112, sort: "kind" },
  { id: "dims", label: "Dimensões", width: 96, sort: "dims", extra: true },
  { id: "duration", label: "Duração", width: 72, sort: "duration", extra: true },
  { id: "size", label: "Tamanho", width: 80, sort: "size" },
];
const DEFAULT: ColId[] = ["modified", "kind", "size"];

/** Colunas visíveis e agrupamento da lista (valem para todas as pastas). */
export function useLayout() {
  const [shown, setShown] = usePref<ColId[]>("columns", DEFAULT);
  const [group, setGroup] = usePref<GroupBy>("group", "none");
  const [dirSizes, setDirSizes] = usePref("dirSizes", false);
  const cols = COLUMNS.filter((c) => shown.includes(c.id));
  return {
    cols,
    group,
    setGroup,
    toggle: (id: ColId) => setShown((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id])),
    template: `minmax(0, 1fr) ${cols.map((c) => `${c.width}px`).join(" ")}`,
    /** soma o tamanho das pastas visíveis na coluna Tamanho */
    dirSizes: dirSizes && shown.includes("size"),
    /** ligar também mostra a coluna Tamanho */
    toggleDirSizes: () => { if (!dirSizes && !shown.includes("size")) setShown((s) => [...s, "size"]); setDirSizes(!dirSizes); },
    /** alguma coluna precisa ler o arquivo */
    extra: cols.some((c) => c.extra),
  };
}
export type Layout = ReturnType<typeof useLayout>;

/** Propriedades lidas sob demanda, só dos caminhos pedidos (as linhas visíveis); ficam em cache por caminho + data. */
export function useProps(items: { path: string; mtime: number; isDir: boolean }[], on: boolean) {
  const cache = useRef(new Map<string, Props | null>()); // null = pedido em andamento
  const [n, bump] = useState(0);
  const keyOf = (it: { path: string; mtime: number }) => `${it.path}|${it.mtime}`;
  const want = useMemo(() => (on ? items.filter((it) => !it.isDir && !cache.current.has(keyOf(it))) : []), [items, on]);
  useEffect(() => {
    if (!want.length) return;
    for (const it of want) cache.current.set(keyOf(it), null);
    itemProps(want.map((it) => it.path))
      .then((r) => r.forEach((p, i) => cache.current.set(keyOf(want[i]), p)))
      .catch(() => want.forEach((it) => cache.current.delete(keyOf(it))))
      .finally(() => bump((n) => n + 1));
  }, [want]);
  // função nova a cada leitura que chega: quem ordena por ela (useMemo) refaz a ordem
  return useMemo(() => (it: { path: string; mtime: number }) => cache.current.get(keyOf(it)) ?? undefined, [n]);
}

/** Valor para ordenar por uma coluna extra; undefined = ainda lendo ou não se aplica. */
export function extraValue(col: SortCol, p: Props | undefined): number | undefined {
  if (!p) return undefined;
  if (col === "created") return p.created ?? undefined;
  if (col === "dims") return p.width && p.height ? p.width * p.height : undefined;
  if (col === "duration") return p.duration ?? undefined;
  return undefined;
}

/** Texto de uma coluna extra; undefined = ainda lendo. */
export function extraText(id: ColId, p: Props | undefined): string | undefined {
  if (!p) return undefined;
  if (id === "created") return formatDate(p.created);
  if (id === "dims") return p.width && p.height ? `${p.width} × ${p.height}` : "";
  if (id === "duration") return p.duration ? formatDuration(p.duration / 1000) : "";
  return "";
}

const tick = (on: boolean) => <MenuItemIndicator className="mind" keepMounted>{on && <Check size={14} strokeWidth={2} />}</MenuItemIndicator>;

/** Botão da barra (só na lista): colunas visíveis e agrupar por. */
export function ViewMenu({ layout }: { layout: Layout }) {
  return (
    <Menu>
      <MenuTrigger className="ib" aria-label="Colunas e grupos" title="Colunas e grupos"><Columns3 size={16} strokeWidth={1.5} aria-hidden /></MenuTrigger>
      <MenuContent className="menu" align="end">
        <MenuGroup>
            <MenuGroupLabel className="mlabel">Colunas</MenuGroupLabel>
            {COLUMNS.map((c) => {
              const on = layout.cols.includes(c);
              return <MenuCheckboxItem key={c.id} value={c.id} className="mi" checked={on} onCheckedChange={() => layout.toggle(c.id)}>{tick(on)}{c.label}</MenuCheckboxItem>;
            })}
            <MenuCheckboxItem value="dirSizes" className="mi" checked={layout.dirSizes} onCheckedChange={layout.toggleDirSizes}>{tick(layout.dirSizes)}Tamanho das pastas</MenuCheckboxItem>
          </MenuGroup>
        <MenuSeparator className="msep" />
        <MenuGroup>
          <MenuGroupLabel className="mlabel">Agrupar por</MenuGroupLabel>
          <MenuRadioGroup value={layout.group} onValueChange={(g) => layout.setGroup(g as GroupBy)}>
            {(Object.keys(GROUP_LABEL) as GroupBy[]).map((g) => <MenuRadioItem key={g} value={g} className="mi">{tick(layout.group === g)}{GROUP_LABEL[g]}</MenuRadioItem>)}
          </MenuRadioGroup>
        </MenuGroup>
      </MenuContent>
    </Menu>
  );
}
