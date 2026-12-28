import { useEffect, useRef, useState } from "react";
import { check, type Update as Upd } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { ArrowDownCircle, CircleCheck, LoaderCircle, RefreshCw, TriangleAlert } from "lucide-react";

const I = { size: 14, strokeWidth: 1.5, "aria-hidden": true } as const;

// Configurações e Ctrl+K usam o mesmo botão da barra de título
let show: ((u: Upd) => void) | null = null;
let ask: (() => void) | null = null;
/** Procura agora; devolve a versão nova ou null se já está na mais nova. */
export async function checkNow() {
  const u = await check();
  if (u) show?.(u);
  return u?.version ?? null;
}
/** Procura pelo botão da barra de título, que mostra o andamento e o resultado. */
export const requestUpdateCheck = () => ask?.();

type State = { kind: "idle" | "checking" | "latest" } | { kind: "error"; msg: string } | { kind: "found"; up: Upd; pct?: number; msg?: string };

/** Botão fixo na barra de título: procura versão nova (releases do GitHub) e, se achar, vira o botão que instala e reinicia. */
export function UpdateButton() {
  const [st, setSt] = useState<State>({ kind: "idle" });
  const now = useRef(st);
  now.current = st;

  const find = () => {
    if (now.current.kind === "checking" || now.current.kind === "found") return;
    setSt({ kind: "checking" });
    checkNow().then((v) => { if (!v) setSt({ kind: "latest" }); }).catch((e) => setSt({ kind: "error", msg: String(e) }));
  };
  useEffect(() => {
    // achado repetido (Configurações, abertura) não interrompe a instalação em andamento
    show = (up) => { if (now.current.kind !== "found") setSt({ kind: "found", up }); };
    ask = find;
    // ao abrir, procura sozinho; sem release publicada ou sem internet, fica quieto
    const t = import.meta.env.PROD ? setTimeout(() => checkNow().catch(() => {}), 5000) : undefined;
    return () => { show = ask = null; clearTimeout(t); };
  }, []);
  // o resultado sem novidade fica à vista por alguns segundos
  useEffect(() => {
    if (st.kind !== "latest" && st.kind !== "error") return;
    const t = setTimeout(() => setSt({ kind: "idle" }), st.kind === "latest" ? 4000 : 8000);
    return () => clearTimeout(t);
  }, [st]);

  if (!import.meta.env.PROD) return null;

  if (st.kind === "found") {
    const { up, pct, msg } = st;
    const busy = pct !== undefined;
    const install = async () => {
      setSt({ kind: "found", up, pct: 0 });
      let total = 0, got = 0;
      try {
        await up.downloadAndInstall((e) => {
          if (e.event === "Started") total = e.data.contentLength ?? 0;
          if (e.event === "Progress") { got += e.data.chunkLength; if (total) setSt({ kind: "found", up, pct: Math.round((got / total) * 100) }); }
        });
        await relaunch();
      } catch (e) { setSt({ kind: "found", up, msg: String(e) }); }
    };
    return (
      <button className={`updbtn ${msg ? "bad" : "new"}`} disabled={busy} onClick={install}
        aria-label={msg ? `A atualização falhou: ${msg}. Tentar de novo` : busy ? "Atualizando" : `Atualizar para a versão ${up.version}`}
        title={msg ? `Não deu para atualizar: ${msg}. Clique para tentar de novo.` : `Jupter ${up.version} disponível (você tem a ${up.currentVersion}). Clique para instalar e reiniciar.`}>
        {busy ? <LoaderCircle className="spin" {...I} /> : msg ? <TriangleAlert {...I} /> : <ArrowDownCircle {...I} />}
        <span>{busy ? `Atualizando… ${pct}%` : msg ? "Tentar de novo" : `v${up.version}`}</span>
      </button>
    );
  }

  const hint = st.kind === "latest" ? "Você está na versão mais nova." : st.kind === "error" ? `Não deu para procurar: ${st.msg}` : st.kind === "checking" ? "Procurando atualizações…" : "Procurar atualizações";
  return (
    <>
      <button className={`updbtn${st.kind === "error" ? " bad" : ""}`} disabled={st.kind === "checking"} onClick={find} aria-label="Procurar atualizações" title={hint}>
        {st.kind === "checking" ? <LoaderCircle className="spin" {...I} /> : st.kind === "latest" ? <CircleCheck {...I} /> : st.kind === "error" ? <TriangleAlert {...I} /> : <RefreshCw {...I} />}
        {st.kind === "latest" && <span>Atualizado</span>}
      </button>
      <span className="sr-only" role="status">{st.kind === "latest" || st.kind === "error" ? hint : ""}</span>
    </>
  );
}
