import { invoke } from "@tauri-apps/api/core";

export type ConvertProgress = {
  job: number;
  done: number;
  total: number;
  /** caminho em conversão; null quando terminou */
  current: string | null;
  /** 0..1 do arquivo atual, quando se sabe (áudio e vídeo) */
  fraction: number | null;
};

export type ConvertSummary = {
  outputs: string[];
  errors: { path: string; message: string }[];
  cancelled: boolean;
};

/** Opções da janela de conversão; sem elas, a conversão padrão. */
export type ConvertOpts = {
  /** imagem (JPG, WebP, AVIF): 1 a 100 */
  quality?: number;
  /** imagem: fator de redução (0.5 = 50%) */
  scale?: number;
  /** imagem: largura máxima em px */
  maxWidth?: number;
  /** vídeo: trecho, em segundos */
  start?: number;
  end?: number;
  /** vídeo: altura máxima em px */
  height?: number;
  /** vídeo (MP4, WebM): menor é melhor */
  crf?: number;
};

/** Formatos de saída para a extensão (minúscula, sem ponto), ex.: ["jpg", "webp", "pdf"]. */
export const convertTargets = (ext: string) => invoke<string[]>("convert_targets", { ext });

/** Converte um por vez; progresso no evento "convert-progress". O original nunca muda: a saída é um arquivo novo ao lado. */
export const convert = (job: number, paths: string[], to: string, opts?: ConvertOpts) => invoke<ConvertSummary>("convert", { job, paths, to, opts });

export const cancelConvert = (job: number) => invoke<void>("cancel_convert", { job });

/** Apaga as saídas (só arquivos criados por conversões desta sessão). Rejeita com string pt-BR. */
export const undoConvert = (outputs: string[]) => invoke<void>("undo_convert", { outputs });
