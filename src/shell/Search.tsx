import { Command, CommandInput, CommandItem, CommandList } from "@ui-sdk/react/command";
import { Dialog, DialogBackdrop, DialogContent, DialogTitle } from "@ui-sdk/react/dialog";
import { CornerDownLeft, Search as SearchIcon, Zap } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { type Hit, type IndexStatus, indexStatus, installService, revealInExplorer, search, type SearchResult } from "../api/search";
import { listen } from "@tauri-apps/api/event";
import { extOf, formatCount, formatSize } from "./format";
import { extsOf, kindOf, parentOf } from "./folder";
import { KindIcon } from "./icons";

const FILTERS: { label: string; exts: string[] }[] = [
  { label: "Tudo", exts: [] },
  { label: "Imagens", exts: extsOf("image") },
  { label: "Vídeos", exts: extsOf("video") },
  { label: "Documentos", exts: extsOf("pdf", "doc", "sheet", "text") },
  { label: "Código", exts: extsOf("code") },
  { label: "Pastas", exts: ["<dir>"] },
];

const norm = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Destaca o primeiro trecho do nome que casa com algum termo (sem acento nem maiúscula). */
function Marked({ name, terms }: { name: string; terms: string[] }) {
  const n = norm(name);
  // NFD de letras latinas comuns mantém o comprimento depois de tirar as marcas, então os índices batem
  for (const t of terms) {
    const i = t ? n.indexOf(t) : -1;
    if (i >= 0 && n.length === name.length) return <>{name.slice(0, i)}<mark>{name.slice(i, i + t.length)}</mark>{name.slice(i + t.length)}</>;
  }
  return <>{name}</>;
}

const asHit = (path: string): Hit => ({ path, name: path.split("\\").pop() ?? path, isDir: false, size: null, modified: null });

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  recent: string[];
  /** Enter: abre o arquivo ou entra na pasta */
  onOpen: (hit: Hit) => void;
  /** Ctrl+Enter: mostra o item na pasta dele, dentro do app */
  onReveal: (hit: Hit) => void;
};

export function Search({ open, onOpenChange, recent, onOpen, onReveal }: Props) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState(0);
  const [res, setRes] = useState<SearchResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [status, setStatus] = useState<IndexStatus | null>(null);
  const [installing, setInstalling] = useState(false);
  const seq = useRef(0);
  const [active, setActive] = useState<string | null>(null);
  const hl = useRef<HTMLSpanElement>(null);
  // um fundo só, que desliza até o resultado destacado; observa o atributo porque o primeiro destaque vem sem re-render
  useEffect(() => {
    const el = hl.current;
    const list = el?.parentElement;
    if (!el || !list) return;
    const place = () => {
      const hit = list.querySelector<HTMLElement>(".hit[data-highlighted]");
      if (!hit) { el.style.opacity = "0"; return; }
      el.style.transition = el.style.opacity === "1" ? "" : "none"; // aparece no lugar, sem vir deslizando do topo
      el.style.transform = `translateY(${hit.offsetTop}px)`;
      el.style.height = `${hit.offsetHeight}px`;
      el.style.opacity = "1";
    };
    place();
    const mo = new MutationObserver(place);
    mo.observe(list, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-highlighted"] });
    return () => mo.disconnect();
  });

  // estado do índice: lido ao abrir e atualizado pelo evento enquanto o painel está aberto
  useEffect(() => {
    if (!open) return;
    indexStatus().then(setStatus).catch(() => {});
    const un = listen<IndexStatus>("index-status", (e) => setStatus(e.payload));
    return () => { un.then((f) => f()); };
  }, [open]);

  // busca com pausa curta enquanto digita; resposta atrasada de uma busca anterior é descartada
  const q = query.trim();
  useEffect(() => {
    if (!open || !q) { setRes(null); setErr(null); return; }
    const id = ++seq.current;
    const t = setTimeout(() => {
      search({ query: q, limit: 200, exts: FILTERS[filter].exts })
        .then((r) => { if (id === seq.current) { setRes(r); setErr(null); } })
        .catch((e) => { if (id === seq.current) setErr(String(e)); });
    }, 90);
    return () => clearTimeout(t);
  }, [q, filter, open, status?.drives.reduce((n, d) => n + d.entries, 0)]);

  const hits: Hit[] = q ? res?.hits ?? [] : recent.map(asHit);
  const byPath = new Map(hits.map((h) => [h.path, h]));
  const terms = norm(q).split(/\s+/).filter((t) => t && !t.includes("\\"));
  const close = () => onOpenChange(false);
  const run = (path: string, reveal: boolean) => {
    const h = byPath.get(path);
    if (!h) return;
    close();
    (reveal ? onReveal : onOpen)(h);
  };
  // atalhos sobre o item destacado: Ctrl+Shift+C copia o caminho, Alt+Enter mostra no Explorer do Windows
  const onKey = (e: React.KeyboardEvent) => {
    if (!active) return;
    if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === "c") {
      e.preventDefault();
      navigator.clipboard.writeText(active);
    } else if (e.altKey && e.key === "Enter") {
      e.preventDefault();
      revealInExplorer(active).catch((x) => setErr(String(x)));
    }
  };

  const indexing = status?.drives.filter((d) => d.state === "indexing") ?? [];
  const entries = status?.drives.reduce((n, d) => n + d.entries, 0) ?? 0;

  return (
    <Dialog open={open} onOpenChange={(o) => { onOpenChange(o); if (!o) setQuery(""); }}>
      <DialogBackdrop className="scrim" />
      <DialogContent className="search" initialFocus="#search-q">
        <DialogTitle className="sr-only">Buscar</DialogTitle>
        <Command filter={false} query={query} onQueryChange={setQuery} onValueChange={(v) => setActive(v as string | null)} onKeyDown={onKey}
          onAction={(value, { event }) => run(value, !!(event as KeyboardEvent | MouseEvent | undefined)?.ctrlKey)}>
          <div className="q">
            <SearchIcon className="i" size={18} strokeWidth={1.75} aria-hidden />
            <CommandInput id="search-q" placeholder="Buscar arquivos e pastas em todos os discos" spellCheck={false} aria-label="Buscar" />
            {q && res && <span className="time">{formatCount(res.total)} {res.total === 1 ? "resultado" : "resultados"} · {res.ms < 10 ? res.ms.toLocaleString("pt-BR", { maximumFractionDigits: 1 }) : formatCount(Math.round(res.ms))} ms</span>}
          </div>
          <div className="fbar" role="group" aria-label="Tipo">
            {FILTERS.map((f, i) => (
              <button key={f.label} className={`fchip${i === filter ? " on" : ""}`} aria-pressed={i === filter} onClick={() => setFilter(i)}>{f.label}</button>
            ))}
            {/* shortcut: busca em todos os discos; escolher discos quando alguém pedir */}
          </div>
          <div className="res">
            {err ? (
              <div className="empty danger"><h3>A busca falhou</h3><p>{err}</p></div>
            ) : q && res && !hits.length ? (
              <div className="empty"><h3>Nada encontrado para “{q}”</h3>
                <p>Procurei em nomes e caminhos de {formatCount(entries)} itens{FILTERS[filter].exts.length ? ` (só ${FILTERS[filter].label.toLowerCase()})` : ""}.</p>
                {filter > 0 && <div className="acts"><button className="btn ghost" onClick={() => setFilter(0)}>Buscar em tudo</button></div>}
              </div>
            ) : !q && !hits.length ? (
              <div className="empty"><p>Digite parte do nome. Vários termos: todos precisam aparecer. Use <span className="mono">\</span> para casar com a pasta.</p></div>
            ) : (
              <>
                <div className="grp">{q ? "Arquivos e pastas" : "Recentes"}</div>
                <CommandList className="hits">
                  <span ref={hl} className="hl" aria-hidden />
                  {hits.map((h) => {
                    const ext = h.isDir ? "" : extOf(h.name);
                    return (
                      <CommandItem key={h.path} value={h.path} className="hit" title={`${h.path}\nAlt+Enter: mostrar no Explorer · Ctrl+Shift+C: copiar caminho`}>
                        <KindIcon kind={kindOf(h.isDir, ext)} />
                        <span className="nm"><Marked name={h.name} terms={terms} /></span>
                        <span className="p">{parentOf(h.path) ?? h.path}</span>
                        <span className="w">{h.size != null && !h.isDir ? formatSize(h.size) : ""}</span>
                        <span className="ret kbd" aria-hidden><CornerDownLeft size={12} /></span>
                      </CommandItem>
                    );
                  })}
                </CommandList>
                {q && res && res.total > hits.length && <div className="more">Mostrando {formatCount(hits.length)} de {formatCount(res.total)}. Refine a busca para ver o resto.</div>}
              </>
            )}
          </div>
        </Command>
        <div className="foot">
          <span><span className="kbd">↑↓</span>navegar</span>
          <span><span className="kbd">Enter</span>abrir</span>
          <span><span className="kbd">Ctrl Enter</span>mostrar na pasta</span>
          <span className="r">
            {status?.service === "not-installed" || status?.service === "stopped" ? (
              <button className="svc" disabled={installing} onClick={() => {
                setInstalling(true);
                installService().then(() => indexStatus().then(setStatus)).catch((e) => setErr(String(e))).finally(() => setInstalling(false));
              }}><Zap size={12} aria-hidden />{installing ? "Ativando…" : "Ativar busca instantânea"}</button>
            ) : null}
            {indexing.length ? (
              <><i className="dot busy" />Indexando {indexing.map((d) => d.root.slice(0, 2)).join(", ")}{indexing[0].progress != null ? ` · ${Math.round(indexing[0].progress * 100)}%` : ""}</>
            ) : status ? (
              <span className="idx" title={`Índice ${status.service === "running" ? "NTFS (serviço)" : "local (varredura)"}`}><i className="dot" />{formatCount(entries)} itens</span>
            ) : null}
          </span>
        </div>
      </DialogContent>
    </Dialog>
  );
}
