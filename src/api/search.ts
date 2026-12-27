import { invoke } from "@tauri-apps/api/core";

export type Hit = {
  path: string;
  name: string;
  isDir: boolean;
  /** bytes; null para pasta ou se não deu para ler */
  size: number | null;
  /** ms desde epoch; o app lê com metadata só dos hits devolvidos */
  modified: number | null;
};

export type SearchResult = {
  hits: Hit[];
  /** todos os achados, além dos `limit` devolvidos */
  total: number;
  /** tempo da busca no índice */
  ms: number;
  /** com filtro de tamanho/data: nem todos os nomes que casam foram examinados */
  partial: boolean;
  /** PDFs escaneados que o OCR não teve tempo de ler; repetir a busca lê mais */
  unread: number;
  /** com `content`: caminho → trecho onde o texto aparece */
  snippets?: Record<string, string>;
};

export type SearchOpts = {
  /** termos separados por espaço, todos no nome; termo com "\" casa no caminho */
  query: string;
  /** padrão 200 */
  limit?: number;
  /** minúsculas, sem ponto; vazio = todas; "<dir>" = só pastas */
  exts?: string[];
  /** "C:\\" ...; vazio = todos */
  drives?: string[];
  /** bytes, inclusivos; filtro de tamanho deixa as pastas de fora */
  minSize?: number;
  maxSize?: number;
  /** ms desde epoch */
  modifiedAfter?: number;
  /** texto dentro do arquivo (texto puro, PDF, Word, PowerPoint e OpenDocument até 16 MB, entre os 5.000 primeiros nomes que casam) */
  content?: string;
};

/** Sem diferenciar maiúsculas nem acentos. Em erro, rejeita com string pt-BR. */
export const search = (opts: SearchOpts) => invoke<SearchResult>("search", { opts });

/** Dos caminhos dados, os que contêm o texto: caminho → trecho. Rejeita se outra busca começou no meio. */
export const contentMatches = (paths: string[], needle: string) => invoke<Record<string, string>>("content_matches", { paths, needle });

export type DriveIndex = {
  root: string;
  state: "ready" | "indexing" | "unavailable";
  entries: number;
  source: "service" | "scan";
  /** 0..1 durante varredura, se souber */
  progress: number | null;
};

export type IndexStatus = { service: "running" | "stopped" | "not-installed"; drives: DriveIndex[] };

/** Também chega pelo evento "index-status" (payload IndexStatus) sempre que algo muda (no máx. 2x/s). */
export const indexStatus = () => invoke<IndexStatus>("index_status");

/** Instala e inicia o serviço (abre o aviso do Windows). Rejeita com string pt-BR se o usuário recusar. */
export const installService = () => invoke<void>("install_service");

/** Abre o Explorer do Windows com o item selecionado. */
export const revealInExplorer = (path: string) => invoke<void>("reveal_in_explorer", { path });
