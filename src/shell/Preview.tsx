import { useEffect, useRef, useState } from "react";
import { Copy, ExternalLink, ScanText, Pin, PinOff, RefreshCw } from "lucide-react";
import { Button } from "@ui-sdk/react/button";
import { convertTargets } from "../api/convert";
import { imageText } from "../api/content";
import { type FileInfo, fileInfo } from "../api/preview";
import { OpenWithButton } from "./OpenWithMenu";
import { cancelTransfer, type DirSize, dirSize } from "../api/fileops";
import type { Kind } from "./data";
import { crumbsOf, formatDate, type Item } from "./folder";
import { formatCount, formatSize } from "./format";
import { KindIcon } from "./icons";
import { kindText } from "./Main";
import { Media, type MediaMeta } from "./preview/Media";
import { HashRow } from "./Quick";
import { Scroll } from "./Scroll";
import { isVfs } from "./vfs";
import { formatDuration } from "./preview/parse";

const I = { size: 16, strokeWidth: 1.5, "aria-hidden": true } as const;
/** Prévias que são lista ou texto ganham a caixa mais alta. */
const TALL: Kind[] = ["pdf", "text", "code", "archive", "sheet", "doc", "model", "other"];

type Props = {
  item?: Item; many?: Item[]; onOpen: (it: Item) => void; pinned: boolean; onTogglePin: (path: string) => void;
  /** converte os arquivos para o formato (minúsculo) */
  onConvert: (paths: string[], to: string) => void;
  /** já há uma conversão rodando */
  converting: boolean;
};

export const LABEL: Record<string, string> = { webp: "WebP", webm: "WebM" };

/** Formatos comuns a todos os arquivos (vazio se algum não converte). */
export function useTargets(files: Item[]) {
  const [targets, setTargets] = useState<string[]>([]);
  const exts = [...new Set(files.map((f) => f.ext))].sort().join(" ");
  useEffect(() => {
    let live = true;
    if (!files.length) { setTargets([]); return; }
    Promise.all(exts.split(" ").map((e) => convertTargets(e)))
      .then((all) => live && setTargets(all.reduce((a, b) => a.filter((x) => b.includes(x)))))
      .catch(() => live && setTargets([]));
    return () => { live = false; };
  }, [exts, files.length]);
  return targets;
}

function Conv({ files, onConvert, converting }: { files: Item[]; onConvert: Props["onConvert"]; converting: boolean }) {
  const targets = useTargets(files);
  if (!targets.length) return null;
  return (
    <div className="conv">
      <span className="lbl"><RefreshCw size={14} strokeWidth={1.5} aria-hidden />Converter {files.length > 1 ? `${formatCount(files.length)} arquivos ` : ""}para</span>
      <div className="chips">{targets.map((f) => (
        <button key={f} className="chip" disabled={converting} title={converting ? "Espere a conversão atual terminar" : undefined}
          onClick={() => onConvert(files.map((x) => x.path), f)}>{LABEL[f] ?? f.toUpperCase()}</button>
      ))}</div>
    </div>
  );
}

export function Preview({ item, many, ...rest }: Props) {
  const { onConvert, converting } = rest;
  // segurando a seta, as trocas chegam a cada poucos ms: aí troca direto, sem fade piscando
  const last = useRef({ key: "", at: 0, fast: false });
  const key = item ? `${item.path}|${item.mtime}|${item.size}` : "";
  if (key !== last.current.key) {
    const now = performance.now();
    last.current = { key, at: now, fast: now - last.current.at < 80 };
  }
  if (many) {
    const files = many.filter((it) => !it.isDir);
    const size = files.reduce((s, it) => s + it.size, 0);
    const folders = many.length - files.length;
    const kinds = [...new Set(many.map((it) => it.kind))].slice(0, 4);
    return (
      <aside className="preview" aria-label="Prévia">
      <Scroll className="pv-vp">
        <div className="pv-media"><div className="pv-stack">{kinds.map((k) => <KindIcon key={k} kind={k} size={40} strokeWidth={1} />)}</div></div>
        <div className="pv-body">
          <div className="pv-name">{formatCount(many.length)} itens selecionados</div>
          <div className="pv-kind">
            {[files.length && `${formatCount(files.length)} ${files.length === 1 ? "arquivo" : "arquivos"}`,
              folders && `${formatCount(folders)} ${folders === 1 ? "pasta" : "pastas"}`].filter(Boolean).join(" · ")}
            {files.length > 0 && ` · ${formatSize(size)}`}
          </div>
          <div className="pv-acts">
            <Button className="btn" onClick={() => navigator.clipboard.writeText(many.map((it) => it.path).join("\r\n"))}><Copy {...I} />Copiar caminhos</Button>
          </div>
          <Conv files={files} onConvert={onConvert} converting={converting} />
        </div>
      </Scroll>
      </aside>
    );
  }
  if (!item) {
    return <aside className="preview" aria-label="Prévia"><div className="pv-hint">A prévia aparece quando você selecionar um arquivo.</div></aside>;
  }
  // mudou o arquivo (ou o conteúdo dele): remonta e carrega de novo
  return <Single key={key} item={item} fast={last.current.fast} {...rest} />;
}

/** Sob demanda (pasta grande leva tempo e mexe no disco); sair da pasta cancela a soma. */
function FolderSize({ path }: { path: string }) {
  const [s, setS] = useState<DirSize | "busy" | string | null>(null);
  const job = useRef(0);
  useEffect(() => () => { if (job.current) cancelTransfer(job.current).catch(() => {}); }, []);
  const run = () => {
    job.current = (Date.now() % 1e9) | 0;
    setS("busy");
    dirSize(job.current, path).then(setS, (e) => setS(String(e))).finally(() => { job.current = 0; });
  };
  if (s === null) return <button className="linkish" onClick={run}>Calcular</button>;
  if (s === "busy") return <span className="pv-busy">Somando…</span>;
  if (typeof s === "string") return <span title={s}>Não deu para somar</span>;
  return <span title={s.denied ? `${formatCount(s.denied)} pastas sem permissão ficaram de fora` : undefined}>
    {formatSize(s.bytes)} · {formatCount(s.files)} {s.files === 1 ? "arquivo" : "arquivos"}, {formatCount(s.dirs)} {s.dirs === 1 ? "pasta" : "pastas"}{s.denied ? " (parcial)" : ""}
  </span>;
}

/** Texto dentro da imagem, sob demanda, pronto para copiar. */
function ImageText({ path }: { path: string }) {
  const [t, setT] = useState<{ text?: string; busy?: boolean; err?: string; copied?: boolean }>({});
  if (t.text == null) return (
    <div className="pv-ocr">
      <Button className="btn" disabled={t.busy} onClick={() => { setT({ busy: true }); imageText(path).then((text) => setT({ text: text.trim() }), (e) => setT({ err: String(e) })); }}><ScanText {...I} />{t.busy ? "Lendo o texto…" : "Ler o texto da imagem"}</Button>
      {t.err && <div className="pv-error" role="alert">{t.err}</div>}
    </div>
  );
  if (!t.text) return <div className="pv-ocr"><p role="status">Nenhum texto encontrado nesta imagem.</p></div>;
  return (
    <div className="pv-ocr">
      <textarea readOnly aria-label="Texto da imagem" value={t.text} rows={Math.min(10, t.text.split("\n").length + 1)} />
      <Button className="btn" onClick={() => { navigator.clipboard.writeText(t.text!); setT({ ...t, copied: true }); }}><Copy {...I} />{t.copied ? "Copiado" : "Copiar o texto"}</Button>
    </div>
  );
}

function Single({ item, onOpen, pinned, onTogglePin, onConvert, converting, fast }: Omit<Props, "item" | "many"> & { item: Item; fast: boolean }) {
  const [info, setInfo] = useState<FileInfo | null>(null);
  const [media, setMedia] = useState<MediaMeta>({});
  const [failure, setFailure] = useState("");
  useEffect(() => { fileInfo(item.path).then(setInfo).catch((e) => setFailure(String(e))); }, [item.path]);

  const where = crumbsOf(item.path).slice(-2, -1)[0]?.[1] ?? item.path;
  return (
    <aside className={`preview${fast ? "" : " pv-in"}`} aria-label="Prévia">
      <Scroll className="pv-vp">
      <div className={`pv-media${!item.isDir && TALL.includes(item.kind) ? " tall" : ""}`}>
        <Media item={item} onMeta={setMedia} />
      </div>
      <div className="pv-body">
        <div className="pv-name">{item.name}</div>
        <div className="pv-kind">{kindText(item)}{item.isDir ? "" : ` · ${formatSize(item.size)}`}</div>
        <div className="pv-acts">
          <Button className="btn" onClick={() => onOpen(item)}><ExternalLink {...I} />Abrir</Button>
          {!item.isDir && <OpenWithButton path={item.path} onFail={setFailure} />}
          <Button className="btn" onClick={() => navigator.clipboard.writeText(item.path)}><Copy {...I} />Copiar caminho</Button>
          {item.isDir && (
            <Button className="btn" onClick={() => onTogglePin(item.path)}>
              {pinned ? <><PinOff {...I} />Desafixar</> : <><Pin {...I} />Fixar na lateral</>}
            </Button>
          )}
        </div>
        {failure && <div className="pv-error" role="alert">{failure}</div>}
        {item.kind === "image" && item.ext !== "svg" && !isVfs(item.path) && <ImageText path={item.path} />}
        {!item.isDir && <Conv files={[item]} onConvert={onConvert} converting={converting} />}
        <dl className="meta">
          {!item.isDir && <><dt>Tamanho</dt><dd>{formatSize(item.size)}</dd></>}
          {item.isDir && <><dt>Tamanho</dt><dd><FolderSize path={item.path} /></dd></>}
          {media.dims && <><dt>Dimensões</dt><dd>{media.dims}</dd></>}
          {Number.isFinite(media.duration) && <><dt>Duração</dt><dd>{formatDuration(media.duration!)}</dd></>}
          {info && <><dt>Criado</dt><dd>{formatDate(info.created)}</dd></>}
          <dt>Modificado</dt><dd>{item.modified}</dd>
          {!item.isDir && <><dt>Hash</dt><dd><HashRow path={item.path} /></dd></>}
          {!!info?.attrs.length && <><dt>Atributos</dt><dd>{info.attrs.join(", ")}</dd></>}
          <dt>Caminho</dt><dd className="mono">{where}</dd>
        </dl>
      </div>
      </Scroll>
    </aside>
  );
}
