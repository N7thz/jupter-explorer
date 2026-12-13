import { ScrollArea, ScrollAreaScrollbar, ScrollAreaThumb, ScrollAreaViewport } from "@ui-sdk/react/scroll-area";
import type { ComponentProps } from "react";

type Props = ComponentProps<"div"> & {
  /** classe da raiz: o lugar no layout (área da grade, borda, fundo, altura máxima) */
  area?: string;
  /** barra horizontal (colunas, abas); a vertical vem por padrão */
  x?: boolean;
  y?: boolean;
};

/** Área rolável com a barra da casa (Scroll Area do UI SDK). O resto das props, `ref` incluída, vai no viewport: é ele que rola, recebe foco e o virtualizador observa. */
export function Scroll({ area, x = false, y = true, children, ...viewport }: Props) {
  return (
    <ScrollArea className={area ? `sa ${area}` : "sa"}>
      <ScrollAreaViewport {...viewport}>{children}</ScrollAreaViewport>
      {y && <ScrollAreaScrollbar className="sa-bar"><ScrollAreaThumb className="sa-thumb" /></ScrollAreaScrollbar>}
      {x && <ScrollAreaScrollbar className="sa-bar" orientation="horizontal"><ScrollAreaThumb className="sa-thumb" /></ScrollAreaScrollbar>}
    </ScrollArea>
  );
}
