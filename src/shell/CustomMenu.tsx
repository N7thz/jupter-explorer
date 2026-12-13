import { MenuItem, MenuItemIcon } from "@ui-sdk/react/menu";
import { Play } from "lucide-react";
import { runCustom } from "../api/system";
import { appliesTo, argvFor, useActions } from "./actions";
import type { Item } from "./folder";

const dirOf = (p: string) => p.slice(0, p.lastIndexOf("\\")) || p;

/** Ações personalizadas que valem para todos os itens escolhidos; cada item roda o comando uma vez. */
export function CustomItems({ items, onFail }: { items: Item[]; onFail: (msg: string) => void }) {
  const [list] = useActions();
  const fit = list.filter((a) => items.every((it) => appliesTo(a, it)));
  return fit.map((a) => (
    <MenuItem key={a.id} className="mi" onSelect={() => {
      for (const it of items) {
        const [program, ...args] = argvFor(a.cmd, it.path, dirOf(it.path));
        runCustom(program, args, dirOf(it.path)).catch((e) => onFail(`${a.name}: ${e}`));
      }
    }}>
      <MenuItemIcon><Play size={16} strokeWidth={1.5} aria-hidden /></MenuItemIcon>{a.name}
    </MenuItem>
  ));
}
