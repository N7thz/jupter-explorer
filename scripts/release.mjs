// Gera o instalador assinado para a atualização automática e o latest.json da release. Não publica nada:
// no fim, mostra o comando `gh release create` para você rodar quando quiser soltar a versão.
// A chave privada fica fora do repositório: %USERPROFILE%\.tauri\jupter-updater.key (sem senha).
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const keyFile = join(process.env.USERPROFILE ?? "", ".tauri", "jupter-updater.key");
if (!existsSync(keyFile)) {
  console.error(`Falta a chave de assinatura em ${keyFile}.\nGere com: bunx tauri signer generate -w "${keyFile}" -p ""`);
  process.exit(1);
}

const conf = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8"));
const version = conf.version;
const env = { ...process.env, TAURI_SIGNING_PRIVATE_KEY: readFileSync(keyFile, "utf8"), TAURI_SIGNING_PRIVATE_KEY_PASSWORD: "" };
const r = spawnSync("bunx", ["tauri", "build"], { stdio: "inherit", env, shell: true });
if (r.status !== 0) process.exit(r.status ?? 1);

const dir = "target/release/bundle/nsis";
const setup = `${conf.productName}_${version}_x64-setup.exe`;
const sig = join(dir, `${setup}.sig`);
if (!existsSync(sig)) {
  console.error(`Não achei ${sig}: o build não gerou a assinatura.`);
  process.exit(1);
}
const asset = setup.replaceAll(" ", ".");  // o GitHub troca espaço por ponto no nome do arquivo enviado
const latest = {
  version,
  notes: `Jupter Explorer ${version}`,
  pub_date: new Date().toISOString(),
  platforms: {
    "windows-x86_64": {
      signature: readFileSync(sig, "utf8").trim(),
      url: `https://github.com/N7thz/jupter-explorer/releases/download/v${version}/${asset}`,
    },
  },
};
writeFileSync(join(dir, "latest.json"), JSON.stringify(latest, null, 2));
console.log(`\nPronto: ${join(dir, setup)} e ${join(dir, "latest.json")}.`);
console.log(`Para publicar (o instalador fica público):\n  gh release create v${version} "${join(dir, setup)}" "${join(dir, "latest.json")}" --title "v${version}" --notes "..."`);
