// Compila o serviço jupter-indexer, garante o FFmpeg e copia para src-tauri/binaries com o nome que o Tauri pede para sidecars.
// bun scripts/sidecar.mjs [debug|release]
import { execSync } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";

const profile = process.argv[2] === "release" ? "release" : "debug";
execSync(`cargo build ${profile === "release" ? "--release " : ""}-p jupter-index --bin jupter-indexer`, { stdio: "inherit" });
const triple = execSync("rustc -vV").toString().match(/host: (\S+)/)[1];
mkdirSync("src-tauri/binaries", { recursive: true });
copyFileSync(`target/${profile}/jupter-indexer.exe`, `src-tauri/binaries/jupter-indexer-${triple}.exe`);
// FFmpeg também é sidecar: baixado uma vez (scripts/ffmpeg.mjs)
execSync("bun scripts/ffmpeg.mjs", { stdio: "inherit" });
