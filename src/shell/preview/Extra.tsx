import { openUrl } from "@tauri-apps/plugin-opener";
import DOMPurify from "dompurify";
import { marked } from "marked";
import PostalMime from "postal-mime";
import { type MouseEvent, useEffect, useRef, useState } from "react";
import { assetUrl, HEAD_MAX, readHead } from "../../api/preview";
import { Seg } from "../controls";
import type { Item } from "../folder";
import { formatSize } from "../format";
import { KindIcon } from "../icons";
import { Scroll } from "../Scroll";
import { fontName, readEpub } from "./formats";
import { Msg, OpenWith, Text, Wait } from "./Media";
import { decodeText } from "./parse";
import "./formats.css";

const WHOLE_MAX = 30 * 1024 * 1024;

/** Arquivo inteiro pelo protocolo asset (o read_head para em 256 KB). */
async function readAll(path: string): Promise<Uint8Array> {
  const r = await fetch(await assetUrl(path));
  if (!r.ok) throw "Não deu para ler o arquivo.";
  return new Uint8Array(await r.arrayBuffer());
}

/** Link num HTML de arquivo: http(s) abre no navegador; o resto não navega (sairia do app). */
function onLink(e: MouseEvent) {
  const a = (e.target as HTMLElement).closest("a");
  if (!a) return;
  e.preventDefault();
  if (/^https?:/i.test(a.href)) openUrl(a.href).catch(() => {});
}

function Rendered({ html, dir }: { html: string; dir: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // imagem relativa (README com docs/tela.png) vira asset; a de fora o CSP bloqueia, então mostra o texto alternativo
    for (const img of ref.current?.querySelectorAll("img") ?? []) {
      const src = img.getAttribute("src") ?? "";
      if (/^data:/i.test(src)) continue;
      if (/^[a-z][\w+.-]*:|^[\\/]/i.test(src)) { img.replaceWith(img.alt ? `[${img.alt}]` : ""); continue; }
      let rel: string;
      try { rel = decodeURIComponent(src.split(/[?#]/)[0]); } catch { continue; }
      assetUrl(`${dir}\\${rel.replace(/\//g, "\\")}`).then((u) => { img.src = u; }, () => img.replaceWith(img.alt));
    }
  }, [html]);
  return <div ref={ref} className="pv-md" onClick={onLink} dangerouslySetInnerHTML={{ __html: html }} />;
}

function Markdown({ item }: { item: Item }) {
  const [mode, setMode] = useState<"view" | "code">("view");
  const load = async () => {
    const text = decodeText(await readHead(item.path, HEAD_MAX));
    if (text === null) throw "Este arquivo não parece ser texto.";
    // DOMPurify tira script, on*, iframe, form… do HTML que o Markdown pode trazer
    return DOMPurify.sanitize(await marked.parse(text, { gfm: true }), { FORBID_TAGS: ["style"] });
  };
  return (
    <div className="pv-box pv-stackbox">
      <div className="pv-bar"><Seg label="Mostrar Markdown como" value={mode} options={[["view", "Visual"], ["code", "Código"]]} onChange={setMode} /></div>
      <div className="pv-grow">
        {mode === "code" ? <Text item={item} /> : (
          <Wait item={item} load={load}>
            {(html) => (
              <Scroll area="pv-box" className="pv-scroll" tabIndex={0}>
                <Rendered html={html} dir={item.path.slice(0, item.path.lastIndexOf("\\"))} />
                {item.size > HEAD_MAX && <div className="pv-note">Mostrando os primeiros 256 KB.</div>}
              </Scroll>
            )}
          </Wait>
        )}
      </div>
    </div>
  );
}

const SIZES = [12, 16, 24, 36, 56];
let fontSeq = 0;

function Font({ item }: { item: Item }) {
  const load = async () => {
    const bytes = await readAll(item.path);
    let name: ReturnType<typeof fontName> = null;
    try { name = fontName(bytes); } catch { /* nome ilegível: fica o do arquivo */ }
    // fonte por ArrayBuffer não passa pelo font-src do CSP; família única para não colidir com a da interface
    const face = new FontFace(`jupter-pv-${++fontSeq}`, bytes.slice().buffer);
    await face.load().catch(() => { throw "Não deu para abrir esta fonte: arquivo quebrado ou formato sem suporte."; });
    document.fonts.add(face);
    return { face, family: name?.family ?? item.name.replace(/\.[^.]+$/, ""), style: name?.style ?? "" };
  };
  if (item.size > WHOLE_MAX) return <Msg item={item}>Fonte grande demais para a prévia ({formatSize(item.size)}).</Msg>;
  return (
    <Wait item={item} load={load} fail={(e) => <Msg item={item}>{e}<OpenWith path={item.path} /></Msg>}>
      {(f) => <FontSample {...f} />}
    </Wait>
  );
}

function FontSample({ face, family, style }: { face: FontFace; family: string; style: string }) {
  useEffect(() => () => { document.fonts.delete(face); }, [face]);
  const css = { fontFamily: `"${face.family}"` };
  return (
    <Scroll area="pv-box" className="pv-scroll" tabIndex={0}>
      <div className="pv-font">
        <div className="pv-font-name">{family}{style && <span> · {style}</span>}</div>
        <div style={css} className="pv-font-abc">ABCDEFGHIJKLMNOPQRSTUVWXYZ<br />abcdefghijklmnopqrstuvwxyz<br />0123456789 áéíõç &amp;?!@</div>
        {SIZES.map((s) => (
          <div key={s} className="pv-font-row"><small>{s}</small><span style={{ ...css, fontSize: s }}>A rápida raposa marrom pula o cão preguiçoso</span></div>
        ))}
      </div>
    </Scroll>
  );
}

function Epub({ item }: { item: Item }) {
  if (item.size > WHOLE_MAX * 4) return <Msg item={item}>EPUB grande demais para a prévia ({formatSize(item.size)}).</Msg>;
  return (
    <Wait item={item} load={async () => {
      const b = readEpub(await readAll(item.path));
      return { ...b, coverUrl: b.cover && URL.createObjectURL(new Blob([b.cover.data.slice()], { type: b.cover.type })) };
    }}>
      {(b) => <Book {...b} item={item} />}
    </Wait>
  );
}

function Book({ item, title, author, publisher, coverUrl, toc }: ReturnType<typeof readEpub> & { item: Item; coverUrl?: string }) {
  useEffect(() => () => { if (coverUrl) URL.revokeObjectURL(coverUrl); }, [coverUrl]);
  return (
    <Scroll area="pv-box" className="pv-scroll" tabIndex={0}>
      <div className="pv-book">
        <div className="pv-book-head">
          {coverUrl ? <img className="pv-book-cover" src={coverUrl} alt={`Capa de ${title ?? item.name}`} /> : <div className="pv-book-cover none"><KindIcon kind="doc" size={32} strokeWidth={1} /></div>}
          <div className="pv-book-meta">
            <strong>{title ?? item.name}</strong>
            {author && <span>{author}</span>}
            {publisher && <small>{publisher}</small>}
          </div>
        </div>
        {toc.length ? (
          <ol className="pv-toc" aria-label="Índice">
            {toc.map((t, i) => <li key={i} style={{ paddingLeft: t.depth * 12 }}>{t.label}</li>)}
          </ol>
        ) : <div className="pv-note">Sem índice.</div>}
      </div>
    </Scroll>
  );
}

const who = (a?: { name?: string; address?: string } | { name?: string; address?: string }[]) =>
  (Array.isArray(a) ? a : a ? [a] : []).map((x) => (x.name && x.address ? `${x.name} <${x.address}>` : x.name || x.address)).join(", ");

/** HTML de e-mail → texto (sem carregar nada de fora). */
function htmlText(html: string): string {
  const doc = new DOMParser().parseFromString(DOMPurify.sanitize(html.replace(/<(br|\/p|\/div|\/tr|\/li|\/h\d)\b[^>]*>/gi, "$&\n")), "text/html");
  return (doc.body.textContent ?? "").replace(/\n{3,}/g, "\n\n").trim();
}

function Email({ item }: { item: Item }) {
  if (item.size > WHOLE_MAX) return <Msg item={item}>E-mail grande demais para a prévia ({formatSize(item.size)}).</Msg>;
  const load = async () => {
    const m = await PostalMime.parse((await readAll(item.path)).slice().buffer);
    const date = m.date ? new Date(m.date) : null;
    return {
      head: [
        ["De", who(m.from)], ["Para", who(m.to)], ["Cc", who(m.cc)], ["Assunto", m.subject ?? ""],
        ["Data", date && !isNaN(+date) ? date.toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" }) : m.date ?? ""],
      ].filter(([, v]) => v),
      body: m.text?.trim() || (m.html ? htmlText(m.html) : ""),
      files: m.attachments.filter((a) => a.disposition !== "inline" || a.filename).map((a) => ({
        name: a.filename || a.mimeType, size: typeof a.content === "string" ? a.content.length : a.content.byteLength,
      })),
    };
  };
  return (
    <Wait item={item} load={load}>
      {(m) => (
        <Scroll area="pv-box" className="pv-scroll" tabIndex={0}>
          <div className="pv-mail">
            <dl>{m.head.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
            {m.files.length > 0 && (
              <ul className="pv-list" aria-label="Anexos">
                {m.files.map((f, i) => <li key={i} title={f.name}><KindIcon kind="other" size={14} /><span>{f.name}</span><small>{formatSize(f.size)}</small></li>)}
              </ul>
            )}
            <pre className="pv-mail-body">{m.body || "Sem corpo de texto."}</pre>
          </div>
        </Scroll>
      )}
    </Wait>
  );
}

export default function Extra({ item }: { item: Item }) {
  switch (item.ext) {
    case "md": case "markdown": return <Markdown item={item} />;
    case "epub": return <Epub item={item} />;
    case "eml": return <Email item={item} />;
    default: return <Font item={item} />;
  }
}
