/** Pastas do índice de conteúdo: a lista nas Configurações e o estado para a busca. */
import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { FolderPlus, X } from "lucide-react";
import { type ContentFolder, contentFolders, pickFolder, setContentFolder } from "../api/content";
import { formatCount } from "./format";

/** null enquanto não se sabe. */
export function useContentFolders(on: boolean) {
  const [list, setList] = useState<ContentFolder[] | null>(null);
  useEffect(() => {
    if (!on) return;
    contentFolders().then(setList).catch(() => setList([]));
    const un = listen<ContentFolder[]>("content-index", (e) => setList(e.payload));
    return () => { un.then((f) => f()); };
  }, [on]);
  return list;
}

const STATE = { ready: "Em dia", missing: "Fora do ar: vale o que já foi lido", error: "Não deu para gravar o índice; tentando de novo" };

export function ContentSection({ open }: { open: boolean }) {
  const list = useContentFolders(open);
  const [err, setErr] = useState("");
  const change = (path: string, on: boolean) => { setErr(""); setContentFolder(path, on).catch((e) => setErr(String(e))); };
  return (
    <>
      <div className="set-row">
        <span className="set-l">Busca dentro dos arquivos
          <small>O texto das pastas incluídas fica pronto para o conteúdo: responder na hora, inclusive o de imagens e PDFs escaneados.</small>
        </span>
        <button className="btn" onClick={() => pickFolder().then((p) => { if (p) change(p, true); }).catch((e) => setErr(String(e)))}><FolderPlus size={14} aria-hidden />Incluir pasta…</button>
      </div>
      {err && <p className="set-err" role="alert">{err}</p>}
      {!!list?.length && (
        <ul className="set-drives set-content">
          {list.map((f) => (
            <li key={f.path}>
              <span className="mono" title={f.path}>{f.path}</span>
              <span>{f.state === "reading" ? <><i className="dot busy" />{f.total ? `Lendo ${formatCount(f.done)} de ${formatCount(f.total)}` : "Lendo…"}</> : f.state === "ready" ? <><i className="dot" />{STATE.ready}</> : STATE[f.state]}</span>
              <button className="ib" aria-label={`Tirar ${f.path} do índice`} title="Tirar do índice e apagar o texto guardado" onClick={() => change(f.path, false)}><X size={14} aria-hidden /></button>
            </li>
          ))}
        </ul>
      )}
      <p className="set-note">O texto lido fica neste computador, sem criptografia. Tirar a pasta apaga o dela; seus arquivos não mudam.</p>
    </>
  );
}
