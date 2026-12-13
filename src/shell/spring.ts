import { getCurrentWebview } from "@tauri-apps/api/webview";
import { useEffect } from "react";
import "./spring.css";

/** Quanto segurar um arrasto sobre uma pasta até ela abrir. */
export const SPRING_MS = 700;

/** Pastas da lista/grade (data-dir) abrem com duplo clique; colunas, árvore, migalhas e lateral abrem com um clique. */
const DBL = "[data-path][data-dir]";
const CLICK = ".mrow:has(> .go), .tree-go, .crumb > button, button.go, button.drive";

/** Alvo de abrir-ao-segurar sob o ponto (coordenadas CSS), ou null. */
export function springTarget(el: Element | null): HTMLElement | null {
  return el?.closest<HTMLElement>(`${DBL}, ${CLICK}`) ?? null;
}

/** Abre a pasta que fica sob um arquivo arrastado por SPRING_MS (spring-loaded); o arrasto continua e soltar segue igual. */
export function useSpring() {
  useEffect(() => {
    let hot: HTMLElement | null = null;
    let timer = 0;
    const set = (el: HTMLElement | null) => {
      if (el === hot) return;
      clearTimeout(timer);
      hot?.removeAttribute("data-spring");
      hot = el;
      if (!el) return;
      el.setAttribute("data-spring", "");
      timer = window.setTimeout(() => {
        if (!el.isConnected) return;
        el.removeAttribute("data-spring");
        if (el.matches(DBL)) el.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
        else el.click();
        // a mesma pasta só abre de novo se o ponteiro sair e voltar
      }, SPRING_MS);
    };
    const un = getCurrentWebview().onDragDropEvent(({ payload: p }) => {
      if (p.type === "over" || p.type === "enter") {
        const r = window.devicePixelRatio || 1;
        set(springTarget(document.elementFromPoint(p.position.x / r, p.position.y / r)));
      } else set(null);
    });
    return () => { set(null); un.then((f) => f()); };
  }, []);
}
