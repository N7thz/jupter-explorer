import { getCurrentWindow } from "@tauri-apps/api/window";
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";

/** Pasta pedida por quem abriu esta janela (aba arrastada para fora); null na janela principal. */
export const windowFolder = new URLSearchParams(location.search).get("open");
/** Só a janela principal guarda as abas e recebe as pastas que o Windows manda abrir. */
export const isMainWindow = getCurrentWindow().label === "main";

/** Janela nova com uma aba em `path`; x/y (tela, px lógicos) põem a aba debaixo do cursor. */
export function openWindow(path: string, x?: number, y?: number): Promise<void> {
  const w = new WebviewWindow(`w-${Date.now().toString(36)}`, {
    url: `index.html?open=${encodeURIComponent(path)}`,
    title: "Jupter Explorer", width: 1100, height: 720, minWidth: 900, minHeight: 560, decorations: false,
    ...(x != null && y != null ? { x: Math.max(0, x - 280), y: Math.max(0, y - 18) } : { center: true }),
  });
  return new Promise((ok, fail) => {
    w.once("tauri://created", () => ok());
    w.once("tauri://error", (e) => fail(String(e.payload)));
  });
}
