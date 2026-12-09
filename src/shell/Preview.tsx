import { Copy, ExternalLink, Pin, PinOff, RefreshCw } from "lucide-react";
import { Button } from "@ui-sdk/react/button";
import type { Kind } from "./data";
import { crumbsOf, type Item } from "./folder";
import { formatCount, formatSize } from "./format";
import { KindIcon } from "./icons";
import { kindText } from "./Main";

const I = { size: 16, strokeWidth: 1.5, "aria-hidden": true } as const;
const CONV: Partial<Record<Kind, string[]>> = {
  image: ["JPG", "PNG", "WebP", "AVIF", "PDF"], video: ["MP4", "WebM", "GIF", "MP3"], audio: ["MP3", "WAV", "FLAC", "OGG"],
  pdf: ["DOCX", "PNG", "TXT"], doc: ["PDF", "TXT"], sheet: ["CSV", "PDF", "JSON"], text: ["PDF", "MD"], code: ["PDF", "HTML"],
  archive: ["7Z", "TAR.GZ"], model: ["OBJ", "STL", "PNG"],
};

type Props = { item?: Item; many?: Item[]; onOpen: (it: Item) => void; pinned: boolean; onTogglePin: (path: string) => void };

export function Preview({ item, many, onOpen, pinned, onTogglePin }: Props) {
  if (many) {
    const files = many.filter((it) => !it.isDir);
    const size = files.reduce((s, it) => s + it.size, 0);
    const folders = many.length - files.length;
    const kinds = [...new Set(many.map((it) => it.kind))].slice(0, 4);
    return (
      <aside className="preview" aria-label="Prévia">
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
        </div>
      </aside>
    );
  }
  if (!item) {
    return <aside className="preview" aria-label="Prévia"><div className="pv-hint">A prévia aparece quando você selecionar um arquivo.</div></aside>;
  }
  // shortcut: chips de conversão ainda sem ação; converter é a Fase 4
  const conv = CONV[item.kind];
  const where = crumbsOf(item.path).slice(-2, -1)[0]?.[1] ?? item.path;
  return (
    <aside className="preview" aria-label="Prévia">
      {/* shortcut: só o ícone do tipo; a prévia real de cada tipo é a Fase 3 */}
      <div className="pv-media"><div className="big"><KindIcon kind={item.kind} size={64} strokeWidth={1} /></div></div>
      <div className="pv-body">
        <div className="pv-name">{item.name}</div>
        <div className="pv-kind">{kindText(item)}{item.isDir ? "" : ` · ${formatSize(item.size)}`}</div>
        <div className="pv-acts">
          <Button className="btn" onClick={() => onOpen(item)}><ExternalLink {...I} />Abrir</Button>
          <Button className="btn" onClick={() => navigator.clipboard.writeText(item.path)}><Copy {...I} />Copiar caminho</Button>
          {item.isDir && (
            <Button className="btn" onClick={() => onTogglePin(item.path)}>
              {pinned ? <><PinOff {...I} />Desafixar</> : <><Pin {...I} />Fixar na lateral</>}
            </Button>
          )}
        </div>
        {conv && (
          <div className="conv">
            <span className="lbl"><RefreshCw size={14} strokeWidth={1.5} aria-hidden />Converter para</span>
            <div className="chips">{conv.map((f) => <button key={f} className="chip">{f}</button>)}</div>
          </div>
        )}
        <dl className="meta">
          {!item.isDir && <><dt>Tamanho</dt><dd>{formatSize(item.size)}</dd></>}
          <dt>Modificado</dt><dd>{item.modified}</dd>
          <dt>Caminho</dt><dd className="mono">{where}</dd>
        </dl>
      </div>
    </aside>
  );
}
