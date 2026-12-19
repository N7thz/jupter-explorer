import { FileText } from "lucide-react";
import { lazy, type ReactNode, Suspense, useEffect, useState } from "react";
import { assetUrl, HEAD_MAX, listArchive, officePdf, readHead, readSheet } from "../../api/preview";
import type { Item } from "../folder";
import { formatCount, formatSize } from "../format";
import { KindIcon } from "../icons";
import { decodeText, hexDump, parseCsv } from "./parse";
import { Scroll } from "../Scroll";
import { Thumb } from "./Thumb";
import { OpenWithButton } from "../OpenWithMenu";

export type MediaMeta = { dims?: string; duration?: number };
type Props = { item: Item; onMeta: (m: MediaMeta) => void };

const IMAGE_MAX = 100 * 1024 * 1024;
const MODEL_MAX = 150 * 1024 * 1024;
const Model = lazy(() => import("./Model"));
const Extra = lazy(() => import("./Extra"));
/** Mostrados pelo Extra.tsx, carregado só quando precisa (marked, DOMPurify, fflate, postal-mime). */
const EXTRA = new Set(["md", "markdown", "ttf", "otf", "woff", "woff2", "epub", "eml"]);

/** O componente é remontado a cada arquivo (key no Preview), então carrega uma vez só. */
function useLoad<T>(load: () => Promise<T>): { data?: T; error?: string } {
  const [state, set] = useState<{ data?: T; error?: string }>({});
  useEffect(() => {
    let alive = true;
    load().then(
      (data) => alive && set({ data }),
      (e) => alive && set({ error: e instanceof Error ? e.message : String(e) }),
    );
    return () => { alive = false; };
  }, []);
  return state;
}

export function Msg({ item, children }: { item: Item; children: ReactNode }) {
  return <div className="big pv-msg" role="status"><KindIcon kind={item.kind} size={48} strokeWidth={1} /><span>{children}</span></div>;
}

type WaitProps<T> = { item: Item; load: () => Promise<T>; children: (data: T) => ReactNode; loading?: string; fail?: (error: string) => ReactNode };

export function Wait<T>({ item, load, children, loading = "Carregando…", fail }: WaitProps<T>) {
  const { data, error } = useLoad(load);
  if (error) return fail ? fail(error) : <Msg item={item}>{error}</Msg>;
  if (data === undefined) return <Msg item={item}>{loading}</Msg>;
  return <>{children(data)}</>;
}

/** <img>/<video> não dizem o motivo da falha: tenta ler 1 byte para separar "sem permissão" de formato. */
function Failed({ item, what }: { item: Item; what: string }) {
  return (
    <Wait item={item} load={() => readHead(item.path, 1).then(() => what)}>
      {(msg) => <Msg item={item}>{msg}</Msg>}
    </Wait>
  );
}

function Picture({ item, onMeta }: Props) {
  const [failed, setFailed] = useState(false);
  if (item.size > IMAGE_MAX) return <Msg item={item}>Imagem grande demais para a prévia ({formatSize(item.size)}).</Msg>;
  // HEIC, RAW, PSD e TIFF o WebView não abre, mas o Windows costuma ter a miniatura
  if (failed) {
    return <Thumb path={item.path} mtime={item.mtime} size={512} className="pv-fit"
      fallback={<Failed item={item} what="Não deu para mostrar: formato sem suporte ou arquivo quebrado." />} />;
  }
  return <Wait item={item} load={() => assetUrl(item.path)}>{(src) => (
    <img className="pv-fit" src={src} alt={item.name} onError={() => setFailed(true)}
      onLoad={(e) => {
        e.currentTarget.dataset.loaded = ""; // aparece com fade só depois de decodificada
        onMeta({ dims: `${e.currentTarget.naturalWidth} × ${e.currentTarget.naturalHeight}` });
      }} />
  )}</Wait>;
}

function Player(p: Props) {
  return <Wait item={p.item} load={() => assetUrl(p.item.path)}>{(src) => <Play {...p} src={src} />}</Wait>;
}

function Play({ item, onMeta, src }: Props & { src: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <Failed item={item} what="O app não toca este formato. Use “Abrir com…”." />;
  const props = {
    src, controls: true, preload: "metadata", "aria-label": item.name, onError: () => setFailed(true),
  } as const;
  if (item.kind === "audio") {
    return (
      <div className="big pv-audio">
        <KindIcon kind="audio" size={48} strokeWidth={1} />
        <audio {...props} onLoadedMetadata={(e) => onMeta({ duration: e.currentTarget.duration })} />
      </div>
    );
  }
  return <video {...props} className="pv-fit" onLoadedMetadata={(e) => {
    const v = e.currentTarget;
    // codec de vídeo sem suporte: carrega só o som, sem erro
    if (!v.videoWidth) return setFailed(true);
    onMeta({ dims: `${v.videoWidth} × ${v.videoHeight}`, duration: v.duration });
  }} />;
}

function Pdf({ item }: { item: Item }) {
  // o <iframe> não avisa erro: confere a assinatura antes
  const load = async () => {
    const head = new TextDecoder("latin1").decode(await readHead(item.path, 1024));
    if (!head.includes("%PDF")) throw "Este PDF está quebrado ou não é um PDF.";
    return await assetUrl(item.path);
  };
  return <Wait item={item} load={load}>{(src) => <iframe className="pv-pdf" src={`${src}#navpanes=0&view=FitH`} title={item.name} />}</Wait>;
}

const OFFICE_DOC = new Set("doc docx docm rtf odt ppt pptx pptm pps ppsx odp".split(" "));
const OFFICE_SHEET = new Set("xls xlsx xlsm ods".split(" "));

export function OpenWith({ path }: { path: string }) {
  const [failure, setFailure] = useState("");
  return (
    <>
      <OpenWithButton path={path} onFail={setFailure} />
      {failure && <span role="alert">{failure}</span>}
    </>
  );
}

/** Documento do Office: `children` é a prévia rápida; o botão troca pelo documento inteiro em PDF. */
function Office({ item, children }: { item: Item; children: ReactNode }) {
  const [full, setFull] = useState(false);
  if (full) {
    return (
      <Wait item={item} load={() => officePdf(item.path).then(assetUrl)} loading="Gerando o PDF…"
        fail={(error) => <Msg item={item}>{error}<OpenWith path={item.path} /></Msg>}>
        {(src) => <iframe className="pv-pdf" src={`${src}#navpanes=0&view=FitH`} title={item.name} />}
      </Wait>
    );
  }
  return (
    <>
      {children}
      <button className="btn pv-full" onClick={() => setFull(true)}><FileText size={16} strokeWidth={1.5} aria-hidden />Ver documento inteiro</button>
    </>
  );
}

/** Extensões que o highlight.js não reconhece pelo nome. */
const LANG: Record<string, string> = { toml: "ini", conf: "ini", cfg: "ini", env: "ini", vue: "xml", svelte: "xml", gpx: "xml", h: "c", hpp: "cpp" };

export function Text({ item }: { item: Item }) {
  const load = async () => {
    const [bytes, { default: hljs }] = await Promise.all([readHead(item.path, HEAD_MAX), import("highlight.js/lib/common")]);
    const text = decodeText(bytes);
    if (text === null) return { hex: hexDump(bytes.subarray(0, 4096)) };
    const lang = LANG[item.ext] ?? item.ext;
    return { text, html: hljs.getLanguage(lang) ? hljs.highlight(text, { language: lang, ignoreIllegals: true }).value : null };
  };
  return (
    <Wait item={item} load={load}>
      {(d) => "hex" in d ? <Scroll x area="pv-box" className="pv-scroll" tabIndex={0}><pre className="pv-code">{d.hex}</pre></Scroll> : (
        <Scroll x area="pv-box" className="pv-scroll" tabIndex={0}>
          {/* o highlight.js escapa o conteúdo do arquivo, então o HTML dele é seguro */}
          {d.html != null ? <pre className="pv-code" dangerouslySetInnerHTML={{ __html: d.html }} /> : <pre className="pv-code">{d.text}</pre>}
          {item.size > HEAD_MAX && <div className="pv-note">Mostrando os primeiros 256 KB.</div>}
        </Scroll>
      )}
    </Wait>
  );
}

function Model3d({ item, onMeta }: Props) {
  const [error, setError] = useState("");
  if (item.ext === "blend") return <Msg item={item}>Sem prévia para arquivos .blend<OpenWith path={item.path} /></Msg>;
  if (item.size > MODEL_MAX) return <Msg item={item}>Modelo grande demais para a prévia ({formatSize(item.size)}).</Msg>;
  if (error) return <Msg item={item}>{error}</Msg>;
  return (
    <Wait item={item} load={() => assetUrl(item.path)}>{(url) => (
      <Suspense fallback={<Msg item={item}>Carregando…</Msg>}>
        <Model url={url} path={item.path} ext={item.ext} onMeta={(dims) => onMeta({ dims })} onError={setError} />
      </Suspense>
    )}</Wait>
  );
}

function Hex({ item }: { item: Item }) {
  return <Wait item={item} load={() => readHead(item.path, 4096)}>{(b) => <Scroll x area="pv-box" className="pv-scroll" tabIndex={0}><pre className="pv-code">{hexDump(b)}</pre></Scroll>}</Wait>;
}

function Table({ item, rows, note }: { item: Item; rows: string[][]; note?: string }) {
  if (!rows.length) return <Msg item={item}>Planilha vazia.</Msg>;
  return (
    <Scroll x area="pv-box" className="pv-scroll" tabIndex={0}>
      <table className="pv-sheet"><tbody>{rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody></table>
      {note && <div className="pv-note">{note}</div>}
    </Scroll>
  );
}

function Spreadsheet({ item }: { item: Item }) {
  if (item.ext === "csv" || item.ext === "tsv") {
    const load = async () => {
      const bytes = await readHead(item.path, HEAD_MAX);
      let text = decodeText(bytes);
      if (text === null) throw "Este arquivo não parece ser texto.";
      // trecho cortado: descarta a última linha incompleta
      if (item.size > bytes.length) text = text.slice(0, text.lastIndexOf("\n") + 1) || text;
      return parseCsv(text);
    };
    return (
      <Wait item={item} load={load}>
        {(rows) => <Table item={item} rows={rows} note={rows.length === 100 || item.size > HEAD_MAX ? "Mostrando o começo do arquivo." : undefined} />}
      </Wait>
    );
  }
  return (
    <Wait item={item} load={() => readSheet(item.path)}>
      {(s) => {
        const note = [
          s.total > s.rows.length && `${s.rows.length} de ${formatCount(s.total)} linhas`,
          s.sheets.length > 1 && `1ª de ${s.sheets.length} planilhas (${s.sheets[0]})`,
        ].filter(Boolean).join(" · ");
        return <Table item={item} rows={s.rows} note={note} />;
      }}
    </Wait>
  );
}

function Compressed({ item }: { item: Item }) {
  return (
    <Wait item={item} load={() => listArchive(item.path)}>
      {(a) => !a.total ? <Msg item={item}>Compactado vazio.</Msg> : (
        <Scroll area="pv-box" className="pv-scroll" tabIndex={0}>
          <ul className="pv-list">
            {a.entries.map((e, i) => (
              <li key={i} title={e.name}>
                <KindIcon kind={e.isDir ? "folder" : "other"} size={14} />
                <span>{e.name}</span>
                <small>{e.isDir ? "" : formatSize(e.size)}</small>
              </li>
            ))}
          </ul>
          <div className="pv-note">
            {a.more ? `Mais de ${formatCount(a.total)} itens` : `${formatCount(a.total)} ${a.total === 1 ? "item" : "itens"}`}
            {a.total > a.entries.length && ` · mostrando ${formatCount(a.entries.length)}`}
          </div>
        </Scroll>
      )}
    </Wait>
  );
}

export function Media({ item, onMeta }: Props) {
  if (item.isDir) return <div className="big"><KindIcon kind={item.kind} size={64} strokeWidth={1} /></div>;
  if (!item.size) return <Msg item={item}>Arquivo vazio.</Msg>;
  if (EXTRA.has(item.ext)) return <Suspense fallback={<Msg item={item}>Carregando…</Msg>}><Extra item={item} /></Suspense>;
  if (OFFICE_SHEET.has(item.ext)) return <Office item={item}><Spreadsheet item={item} /></Office>;
  if (OFFICE_DOC.has(item.ext)) {
    // a miniatura do Windows mostra a 1ª página quando há Office (ou o arquivo foi salvo com uma)
    return (
      <Office item={item}>
        <Thumb path={item.path} mtime={item.mtime} size={768} className="pv-fit"
          loading={<Msg item={item}>Carregando…</Msg>}
          fallback={<Msg item={item}>Sem prévia para este arquivo<OpenWith path={item.path} /></Msg>} />
      </Office>
    );
  }
  switch (item.kind) {
    case "image": return <Picture item={item} onMeta={onMeta} />;
    case "video": case "audio": return <Player item={item} onMeta={onMeta} />;
    case "pdf": return <Pdf item={item} />;
    case "text": case "code": return <Text item={item} />;
    case "sheet": return <Spreadsheet item={item} />;
    case "archive": return <Compressed item={item} />;
    case "model": return <Model3d item={item} onMeta={onMeta} />;
    // tipos sem prévia própria (PSD, CAD…): miniatura do Windows, se houver
    default: return <Thumb path={item.path} mtime={item.mtime} size={512} className="pv-fit" fallback={<Hex item={item} />} />;
  }
}
