import {
  Archive, Box, File, FileCode, FileSpreadsheet, FileText, Folder, Image, Music, Video, type LucideProps,
} from "lucide-react";
import type { Kind } from "./data";

const BY_KIND = {
  folder: Folder, image: Image, video: Video, audio: Music, pdf: FileText, doc: FileText,
  sheet: FileSpreadsheet, code: FileCode, text: FileText, archive: Archive, model: Box, other: File,
} as const;

/** Ícone de tipo de arquivo, colorido pela categoria (tokens --type-*). */
export function KindIcon({ kind, size = 16, ...p }: { kind: Kind } & LucideProps) {
  const I = BY_KIND[kind];
  return <I size={size} strokeWidth={1.5} className={`ft ${kind}`} aria-hidden {...p} />;
}

export const KIND_LABEL: Record<Kind, string> = {
  folder: "Pasta", image: "Imagem", video: "Vídeo", audio: "Áudio", pdf: "Documento PDF", doc: "Documento",
  sheet: "Planilha", code: "Código", text: "Texto", archive: "Compactado", model: "Modelo 3D", other: "Arquivo",
};
