// Baixa o FFmpeg (build "essentials" da gyan.dev, licença GPL) uma vez, confere o SHA-256 e deixa
// em src-tauri/binaries como sidecar do Tauri, com a licença ao lado. bun scripts/ffmpeg.mjs
import { createHash } from "node:crypto";
import { execSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// versão fixa: trocar as duas linhas juntas (o hash está em <url>.sha256)
const URL = "https://www.gyan.dev/ffmpeg/builds/packages/ffmpeg-9.1-essentials_build.zip";
const SHA256 = "b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd";

const triple = execSync("rustc -vV").toString().match(/host: (\S+)/)[1];
const exe = `src-tauri/binaries/ffmpeg-${triple}.exe`;
const license = "src-tauri/binaries/FFMPEG-LICENSE.txt";
if (existsSync(exe) && existsSync(license)) process.exit(0);

// o zip fica em cache em target/ para não baixar de novo se algo depois falhar
const cache = "target/ffmpeg-essentials.zip";
const sha = (b) => createHash("sha256").update(b).digest("hex");
let zip = existsSync(cache) ? readFileSync(cache) : null;
if (!zip || sha(zip) !== SHA256) {
  console.log("Baixando o FFmpeg (~115 MB, só na primeira vez)…");
  const res = await fetch(URL);
  if (!res.ok) throw new Error(`download do FFmpeg falhou: HTTP ${res.status}`);
  zip = Buffer.from(await res.arrayBuffer());
  const got = sha(zip);
  if (got !== SHA256) throw new Error(`SHA-256 do FFmpeg não confere (${got}); não vou usar o arquivo`);
  mkdirSync("target", { recursive: true });
  writeFileSync(cache, zip);
}

const dir = mkdtempSync(join(tmpdir(), "jupter-ffmpeg-"));
try {
  writeFileSync(join(dir, "ffmpeg.zip"), zip);
  // o tar do Windows (bsdtar) abre zip; o do Git Bash (GNU) não
  execSync(`"${process.env.SystemRoot ?? "C:\\Windows"}\\System32\\tar.exe" -xf ffmpeg.zip`, { cwd: dir });
  const root = join(dir, readdirSync(dir).find((d) => d.startsWith("ffmpeg-") && !d.endsWith(".zip")));
  mkdirSync("src-tauri/binaries", { recursive: true });
  copyFileSync(join(root, "bin", "ffmpeg.exe"), exe);
  const readme = readFileSync(join(root, "README.txt"), "utf8");
  writeFileSync(license, `FFmpeg ${URL}\nCódigo-fonte: https://ffmpeg.org/download.html · Licença: GPL v3 (https://www.gnu.org/licenses/gpl-3.0.html)\n\n${readFileSync(join(root, "LICENSE"), "utf8")}\n\n${readme}`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log(`FFmpeg pronto em ${exe}`);
