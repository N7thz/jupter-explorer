// Compila o serviço jupter-indexer, garante o FFmpeg e copia para src-tauri/binaries com o nome que o Tauri pede para sidecars.
// bun scripts/sidecar.mjs [debug|release]
import { execSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync } from "node:fs";

const profile = process.argv[2] === "release" ? "release" : "debug";
try {
  execSync(`cargo build ${profile === "release" ? "--release " : ""}-p jupter-index --bin jupter-indexer`, { stdio: "inherit" });
} catch (e) {
  // o serviço instalado no dev roda de target\debug e trava o exe; segue com o já compilado
  if (profile === "release" || !existsSync("target/debug/jupter-indexer.exe")) throw e;
  console.warn("\n[sidecar] jupter-indexer em uso (serviço rodando?): seguindo com o exe já compilado. Pare o serviço para atualizá-lo.\n");
}
const triple = execSync("rustc -vV").toString().match(/host: (\S+)/)[1];
mkdirSync("src-tauri/binaries", { recursive: true });
copyFileSync(`target/${profile}/jupter-indexer.exe`, `src-tauri/binaries/jupter-indexer-${triple}.exe`);
// FFmpeg também é sidecar: baixado uma vez (scripts/ffmpeg.mjs)
execSync("bun scripts/ffmpeg.mjs", { stdio: "inherit" });
