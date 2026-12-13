import { useEffect, useState } from "react";
import { check, type Update as Upd } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { Download, LoaderCircle, X } from "lucide-react";

// "Procurar atualização" nas Configurações mostra o achado nesta mesma faixa
let show: ((u: Upd) => void) | null = null;
/** Procura agora; devolve a versão nova ou null se já está na mais nova. */
export async function checkNow() {
  const u = await check();
  if (u) show?.(u);
  return u?.version ?? null;
}

/** Procura versão nova (releases do GitHub) alguns segundos depois de abrir; só no app instalado. */
export function UpdateStrip() {
  const [up, setUp] = useState<Upd | null>(null);
  const [state, setState] = useState<"idle" | "installing" | "failed">("idle");
  const [pct, setPct] = useState(0);
  const [msg, setMsg] = useState("");
  useEffect(() => { show = setUp; return () => { show = null; }; }, []);

  useEffect(() => {
    if (!import.meta.env.PROD) return;
    // sem release publicada, sem internet: fica quieto
    const t = setTimeout(() => check().then((u) => u && setUp(u)).catch(() => {}), 5000);
    return () => clearTimeout(t);
  }, []);

  if (!up) return null;
  const install = async () => {
    setState("installing");
    let total = 0, got = 0;
    try {
      await up.downloadAndInstall((e) => {
        if (e.event === "Started") total = e.data.contentLength ?? 0;
        if (e.event === "Progress") { got += e.data.chunkLength; if (total) setPct(Math.round((got / total) * 100)); }
      });
      await relaunch();
    } catch (e) { setState("failed"); setMsg(String(e)); }
  };

  return (
    <div className={`job upd${state === "failed" ? " bad" : ""}`} role="status">
      <span className="ico">{state === "installing" ? <LoaderCircle className="spin" size={18} aria-hidden /> : <Download size={18} aria-hidden />}</span>
      <span className="ttl">{state === "failed" ? "A atualização falhou" : `Jupter ${up.version} disponível`}</span>
      <span className="sub">{state === "failed" ? msg : state === "installing" ? `Baixando… ${pct}%` : "O app fecha, instala e abre de novo."}</span>
      <span className="acts">
        {state !== "installing" && <button className="btn primary" onClick={install}>{state === "failed" ? "Tentar de novo" : "Instalar e reiniciar"}</button>}
        {state !== "installing" && <button className="ib" aria-label="Agora não" title="Agora não" onClick={() => setUp(null)}><X size={16} aria-hidden /></button>}
      </span>
    </div>
  );
}
