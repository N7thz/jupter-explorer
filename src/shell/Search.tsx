/*
 * Painel Ctrl+K. Busca arquivos (filtros no texto: ver searchQuery.ts) e, com o texto começando
 * em ">", lista os comandos da prop `commands`: { id, label, hint?, keywords?, run }[],
 * filtrados por label + keywords; `run` roda com o painel já fechado.
 */
import { Command, CommandInput, CommandItem, CommandList } from "@ui-sdk/react/command";
import { Dialog, DialogBackdrop, DialogContent, DialogTitle } from "@ui-sdk/react/dialog";
import { Bookmark, ChevronRight, CornerDownLeft, Search as SearchIcon, X, Zap } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { contentMatches, type Hit, type IndexStatus, indexStatus, installService, revealInExplorer, search, type SearchResult } from "../api/search";
import { listen } from "@tauri-apps/api/event";
import { extOf, formatCount, formatSize } from "./format";
import { kindOf, parentOf } from "./folder";
import { FILTERS, optsOf, searches, tagHits, typesOf, withMeta } from "./saved";
import { useTags } from "./TagViews";
import { useContentFolders } from "./ContentFolders";
import { KindIcon } from "./icons";
import { Scroll } from "./Scroll";
import { commandText, parseQuery, removeToken } from "./searchQuery";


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

const unreadText = (n: number) => `${formatCount(n)} ${n === 1 ? "PDF escaneado ficou" : "PDFs escaneados ficaram"} sem ler (o reconhecimento de texto demora). Repita a busca para ler mais.`;

const asHit = (path: string): Hit => ({ path, name: path.split("\\").pop() ?? path, isDir: false, size: null, modified: null });

export type SearchCommand = { id: string; label: string; hint?: string; keywords?: string; run: () => void };

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  recent: string[];
  /** Enter: abre o arquivo ou entra na pasta */
  onOpen: (hit: Hit) => void;
  /** Ctrl+Enter: mostra o item na pasta dele, dentro do app */
  onReveal: (hit: Hit) => void;
  commands?: SearchCommand[];
};

export function Search({ open, onOpenChange, recent, onOpen, onReveal, commands = [] }: Props) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState(0);
  const [disk, setDisk] = useState("");
  const [res, setRes] = useState<SearchResult | null>(null);
  /** itens das etiquetas já com tamanho e data lidos do disco */
  const [tagRes, setTagRes] = useState<{ key: string; hits: Hit[]; snippets?: Record<string, string> } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  /** busca por conteúdo em curso (lê arquivos, leva segundos) */
  const [reading, setReading] = useState(false);
  const [status, setStatus] = useState<IndexStatus | null>(null);
  const [installing, setInstalling] = useState(false);
  const seq = useRef(0);
  const [active, setActive] = useState<string | null>(null);
  /** nome sendo digitado para "Salvar esta busca"; null = botão */
  const [naming, setNaming] = useState<string | null>(null);
  const tagState = useTags();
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
  const cmd = commandText(q);
  const parsed = parseQuery(cmd == null ? q : "");
  const { text, chips, exts } = parsed;
  // ext: digitado vale no lugar do chip de tipo
  const type = exts.length ? -1 : filter;
  // com etiqueta:, os itens vêm das etiquetas e não do índice; tamanho e data são lidos do disco para os filtros
  const tagged = tagHits(tagState, parsed, typesOf(parsed, filter));
  const tagKey = tagged && JSON.stringify([tagged.map((h) => h.path), parsed.minSize, parsed.maxSize, parsed.modifiedAfter, parsed.content]);
  useEffect(() => {
    if (!open || !tagged) return;
    let alive = true;
    withMeta(tagged, parsed).then(async (hits) => {
      if (!parsed.content) { if (alive) setTagRes({ key: tagKey!, hits }); return; }
      setReading(true);
      const snippets = await contentMatches(hits.map((h) => h.path), parsed.content).catch(() => null);
      if (!alive || !snippets) return; // outra busca tomou o lugar
      setReading(false);
      setTagRes({ key: tagKey!, hits: hits.filter((h) => h.path in snippets), snippets });
    });
    return () => { alive = false; };
  }, [tagKey, open]);
  // só `conteúdo:`, sem nome: quem responde é o índice de conteúdo, se houver pasta nele
  const folders = useContentFolders(open);
  const canSearch = !!text || ((parsed.content?.length ?? 0) >= 3 && !!folders?.length);
  const opts = JSON.stringify(tagged ? null : optsOf(parsed, filter, disk, 200));
  useEffect(() => {
    // resposta de uma busca anterior ainda em curso não vale mais
    const id = ++seq.current;
    setReading(false);
    if (!open || !canSearch || tagged) { setRes(null); setErr(null); return; }
    const content = !!parsed.content;
    if (content) setRes(null);
    const t = setTimeout(() => {
      setReading(content);
      search(JSON.parse(opts))
        .then((r) => { if (id === seq.current) { setRes(r); setErr(null); } })
        .catch((e) => { if (id === seq.current) setErr(String(e)); })
        .finally(() => { if (id === seq.current) setReading(false); });
    }, content ? 400 : 90); // ler arquivos custa: espera parar de digitar
    return () => clearTimeout(t);
  }, [opts, open, canSearch, status?.drives.reduce((n, d) => n + d.entries, 0)]);

  const tagFiltered = parsed.minSize != null || parsed.maxSize != null || parsed.modifiedAfter != null || !!parsed.content;
  // enquanto lê do disco: sem filtro de tamanho/data mostra já a lista das etiquetas
  const tagList = tagged && (tagRes?.key === tagKey ? tagRes.hits : tagFiltered ? [] : tagged);
  const hits: Hit[] = cmd != null ? [] : tagList || (q ? res?.hits ?? [] : recent.map(asHit));
  const byPath = new Map(hits.map((h) => [h.path, h]));
  const snippets = (tagged ? tagRes?.snippets : res?.snippets) ?? {};
  const contentTerms = norm(parsed.content ?? "").split(/\s+/).filter(Boolean);
  const found = cmd == null ? [] : commands.filter((c) => cmd.split(/\s+/).every((t) => norm(`${c.label} ${c.keywords ?? ""}`).includes(t)));
  const terms = norm(text).split(/\s+/).filter((t) => t && !t.includes("\\"));
  const close = () => onOpenChange(false);
  const run = (path: string, reveal: boolean) => {
    if (cmd != null) {
      const c = found.find((c) => c.id === path);
      if (c) { close(); setQuery(""); c.run(); }
      return;
    }
    const h = byPath.get(path);
    if (!h) return;
    close();
    (reveal ? onReveal : onOpen)(h);
  };
  // atalhos sobre o item destacado: Ctrl+Shift+C copia o caminho, Alt+Enter mostra no Explorer do Windows
  const onKey = (e: React.KeyboardEvent) => {
    if (!active || cmd != null) return;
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
    <Dialog open={open} onOpenChange={(o) => { onOpenChange(o); if (!o) { setQuery(""); setNaming(null); } }}>
      <DialogBackdrop className="scrim" />
      <DialogContent className="search" initialFocus="#search-q">
        <DialogTitle className="sr-only">Buscar</DialogTitle>
        <Command filter={false} query={query} onQueryChange={setQuery} onValueChange={(v) => setActive(v as string | null)} onKeyDown={onKey}
          onAction={(value, { event }) => run(value, !!(event as KeyboardEvent | MouseEvent | undefined)?.ctrlKey)}>
          <div className="q">
            <SearchIcon className="i" size={18} strokeWidth={1.75} aria-hidden />
            <CommandInput id="search-q" placeholder="Buscar arquivos e pastas em todos os discos" spellCheck={false} aria-label="Buscar" />
            {canSearch && res && <span className="time">{formatCount(res.total)} {res.total === 1 ? "resultado" : "resultados"} · {res.ms < 10 ? Math.abs(res.ms).toLocaleString("pt-BR", { maximumFractionDigits: 1 }) : formatCount(Math.round(res.ms))} ms</span>}
          </div>
          {cmd == null && (
            <div className="fbar">
              <div role="group" aria-label="Tipo">
                {FILTERS.map((f, i) => (
                  <button key={f.label} className={`fchip${i === type ? " on" : ""}`} aria-pressed={i === type}
                    onClick={() => { setFilter(i); if (exts.length) setQuery(q.split(/\s+/).filter((t) => !/^ext:/i.test(t)).join(" ")); }}>{f.label}</button>
                ))}
              </div>
              {(status?.drives.length ?? 0) > 1 && (
                <div role="group" aria-label="Disco">
                  {["", ...status!.drives.map((d) => d.root)].map((d) => (
                    <button key={d} className={`fchip${d === disk ? " on" : ""}`} aria-pressed={d === disk} onClick={() => setDisk(d)}>{d ? d.slice(0, 2) : "Todos"}</button>
                  ))}
                </div>
              )}
              {chips.length > 0 && (
                <div role="group" aria-label="Filtros digitados">
                  {chips.map((c) => (
                    <button key={c.index} className={`fchip ${c.bad ? "bad" : "on"}`} aria-label={`Remover filtro ${c.label}`}
                      title={c.bad ? "Filtro não reconhecido. Use >100mb, <1kb, ext:pdf,jpg, modificado:hoje, semana, mês, etiqueta:vermelho ou conteúdo:texto" : "Remover filtro"}
                      onClick={() => { setQuery(removeToken(q, c.index, c.span)); document.getElementById("search-q")?.focus(); }}>
                      {c.label}<X size={11} aria-hidden />
                    </button>
                  ))}
                </div>
              )}
              {(canSearch || tagged) && !chips.some((c) => c.bad) && (naming == null ? (
                <div className="savebar"><button className="fchip" onClick={() => setNaming(text || q)}><Bookmark size={11} aria-hidden />Salvar esta busca</button></div>
              ) : (
                <form className="savebar" onSubmit={(e) => {
                  e.preventDefault();
                  if (!naming.trim()) return;
                  searches.add({ name: naming, query: q, filter: type < 0 ? 0 : type, disk });
                  setNaming(null);
                  document.getElementById("search-q")?.focus();
                }}>
                  <input autoFocus value={naming} onChange={(e) => setNaming(e.target.value)} aria-label="Nome da busca salva" maxLength={60}
                    onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Escape") { e.preventDefault(); setNaming(null); document.getElementById("search-q")?.focus(); } }} />
                  <button className="fchip on" type="submit">Salvar</button>
                </form>
              ))}
            </div>
          )}
          <Scroll className="res">
            {cmd != null && !found.length ? (
              <div className="empty"><p>{commands.length ? "Nenhum comando com esse nome." : "Nenhum comando disponível."}</p></div>
            ) : cmd != null ? (
              <>
                <div className="grp">Comandos</div>
                <CommandList className="hits">
                  <span ref={hl} className="hl" aria-hidden />
                  {found.map((c) => (
                    <CommandItem key={c.id} value={c.id} className="hit cmd">
                      <ChevronRight size={16} aria-hidden />
                      <span className="nm">{c.label}</span>
                      <span className="w">{c.hint}</span>
                      <span className="ret kbd" aria-hidden><CornerDownLeft size={12} /></span>
                    </CommandItem>
                  ))}
                </CommandList>
              </>
            ) : err ? (
              <div className="empty danger"><h3>A busca falhou</h3><p>{err}</p></div>
            ) : q && !canSearch && !tagged ? (
              <div className="empty">{parsed.content && <p>Para procurar só pelo conteúdo, inclua pastas em Configurações → Busca dentro dos arquivos e escreva ao menos 3 letras.</p>}<p>Os filtros precisam de ao menos parte do nome ou da pasta. Digite junto, como <span className="mono">foto &gt;1mb</span> ou <span className="mono">d:\projetos\ conteúdo:senha</span>.</p></div>
            ) : tagged && !hits.length ? (
              <div className="empty"><h3>Nenhum item com essa etiqueta</h3><p>Marque arquivos e pastas pelo clique direito, em Etiquetas.</p></div>
            ) : q && res && !hits.length ? (
              <div className="empty"><h3>Nada encontrado para “{q}”</h3>
                <p>{res.partial
                  ? "Os filtros só olharam os primeiros 5.000 nomes que casam. Escreva mais do nome."
                  : res.unread ? unreadText(res.unread)
                  : !text ? "Procurei dentro dos arquivos das pastas incluídas em Configurações → Busca dentro dos arquivos."
                  : <>Procurei em nomes e caminhos de {formatCount(entries)} itens{type > 0 ? ` (só ${FILTERS[type].label.toLowerCase()})` : ""}{disk ? ` no disco ${disk.slice(0, 2)}` : ""}.</>}</p>
                {(type > 0 || disk) && <div className="acts"><button className="btn ghost" onClick={() => { setFilter(0); setDisk(""); }}>Buscar em tudo</button></div>}
              </div>
            ) : !q && !hits.length ? (
              <div className="empty"><p>Digite parte do nome. Vários termos: todos precisam aparecer. Use <span className="mono">\</span> para casar com a pasta.</p>
                <p>Filtros: <span className="mono">&gt;100mb &lt;1kb ext:jpg,png modificado:semana etiqueta:vermelho</span></p>
                <p>Texto dentro dos arquivos: <span className="mono">conteúdo:</span> no fim, com parte do nome ou da pasta, como <span className="mono">d:\notas\ conteúdo:senha do wifi</span>.</p></div>
            ) : (
              <>
                <div className="grp">{reading ? "Procurando dentro dos arquivos…" : q ? "Arquivos e pastas" : "Recentes"}</div>
                <CommandList className="hits">
                  <span ref={hl} className="hl" aria-hidden />
                  {hits.map((h) => {
                    const ext = h.isDir ? "" : extOf(h.name);
                    return (
                      <CommandItem key={h.path} value={h.path} className="hit" title={`${h.path}\nAlt+Enter: mostrar no Explorer · Ctrl+Shift+C: copiar caminho`}>
                        <KindIcon kind={kindOf(h.isDir, ext)} />
                        <span className="nm"><Marked name={h.name} terms={terms} /></span>
                        <span className="p">{parentOf(h.path) ?? h.path}</span>
                        {snippets[h.path] && <span className="sn"><Marked name={snippets[h.path]} terms={contentTerms} /></span>}
                        <span className="w">{h.size != null && !h.isDir ? formatSize(h.size) : ""}</span>
                        <span className="ret kbd" aria-hidden><CornerDownLeft size={12} /></span>
                      </CommandItem>
                    );
                  })}
                </CommandList>
                {q && res?.partial
                  ? <div className="more">Filtros aplicados só aos primeiros 5.000 nomes que casam. Escreva mais do nome.</div>
                  : q && res?.unread ? <div className="more">{unreadText(res.unread)}</div>
                  : q && res && res.total > hits.length && <div className="more">Mostrando {formatCount(hits.length)} de {formatCount(res.total)}. Refine a busca para ver o resto.</div>}
              </>
            )}
          </Scroll>
        </Command>
        <div className="foot">
          <span><span className="kbd">↑↓</span>navegar</span>
          <span><span className="kbd">Enter</span>{cmd != null ? "executar" : "abrir"}</span>
          {cmd == null && <span><span className="kbd">Ctrl Enter</span>na pasta</span>}
          <span><span className="kbd">&gt;</span>comandos</span>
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
