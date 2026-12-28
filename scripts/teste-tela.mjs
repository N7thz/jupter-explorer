/**
 * Teste de tela: abre o app de verdade (dev), com perfil e dados numa pasta temporária, e usa as features pela tela.
 * `bun run teste:tela`. Leva ~1 min depois de compilado. Com `--manter`, usa um app já aberto na porta 9333 e não fecha.
 * O que o teste manda para a Lixeira do Windows sai dela no fim (só os itens da pasta temporária).
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PORT = 9333, ZIP = "UEsDBBQAAQBjALGYm10AAAAALQAAABEAAAALAAsAc2VncmVkby50eHQBmQcAAgBBRQMAAI9UvFwqMwowFMrJ3bRZnALS8Djkf6q6u60ysD/9De5QuoWSXpFZ4cZUfjrInVBLAQIUABQAAQBjALGYm10AAAAALQAAABEAAAALAAsAAAAAAAAAAACAAQAAAABzZWdyZWRvLnR4dAGZBwACAEFFAwAAUEsFBgAAAAABAAEARAAAAGEAAAAAAA==";
const keep = process.argv.includes("--manter");
const base = mkdtempSync(join(tmpdir(), "jupter-tela-"));
const dir = join(base, "arquivos");
mkdirSync(dir);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const put = (p, text = "x") => { mkdirSync(join(dir, p, ".."), { recursive: true }); writeFileSync(join(dir, p), text); };

let app;
if (!keep) {
  const data = join(base, "dados");
  mkdirSync(data);
  // sem recopiar os binários: o serviço de busca da máquina pode estar usando o de target\debug
  app = spawn("bun", ["run", "tauri", "dev", "--config", '{"bundle":{"externalBin":[]},"build":{"beforeDevCommand":"bun run dev"}}'],
    { stdio: "ignore", env: { ...process.env, LOCALAPPDATA: data, WEBVIEW2_USER_DATA_FOLDER: join(base, "wv"), WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}` } });
}

// ---------- WebView ----------
const target = async () => (await fetch(`http://127.0.0.1:${PORT}/json`).then((r) => r.json()).catch(() => [])).find((t) => t.type === "page" && t.url.includes("1430"));
let page;
for (let i = 0; i < 300 && !(page = await target()); i++) await sleep(2000);
if (!page) { console.error("O app não abriu em 10 min."); process.exit(1); }
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0;
const wait = new Map(), errors = [];
ws.onmessage = (m) => {
  const d = JSON.parse(m.data);
  if (d.id) { wait.get(d.id)?.(d.result ?? d.error); wait.delete(d.id); }
  else if (d.method === "Runtime.exceptionThrown") errors.push(d.params.exceptionDetails.exception?.description ?? d.params.exceptionDetails.text);
};
const cdp = (method, params = {}) => new Promise((r) => { wait.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
const js = async (expression) => {
  const r = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
};
await cdp("Runtime.enable"); await cdp("Page.enable");
const S = JSON.stringify;
/** espera a expressão virar verdade */
const until = async (expr, ms = 8000) => { for (const t = Date.now(); Date.now() - t < ms; await sleep(100)) { const v = await js(expr); if (v) return v; } return false; };
const text = (sel, t) => `[...document.querySelectorAll(${S(sel)})].some(e=>e.textContent.includes(${S(t)}))`;
const click = async (sel, t = "") => {
  if (!(await until(`[...document.querySelectorAll(${S(sel)})].some(e=>e.textContent.includes(${S(t)})&&!e.disabled)`))) throw new Error(`não achei ${sel} “${t}”`);
  await js(`(()=>{const e=[...document.querySelectorAll(${S(sel)})].find(e=>e.textContent.includes(${S(t)})&&!e.disabled);const o={bubbles:true,cancelable:true,button:0,pointerId:1,pointerType:"mouse",isPrimary:true};for(const [C,n] of [[PointerEvent,"pointerdown"],[MouseEvent,"mousedown"],[PointerEvent,"pointerup"],[MouseEvent,"mouseup"]])e.dispatchEvent(new C(n,o));e.click()})()`);
};
const type = (sel, v) => js(`(()=>{const e=document.querySelector(${S(sel)});Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(e,${S(v)});e.dispatchEvent(new Event("input",{bubbles:true}))})()`);
const key = (k, ctrl = false) => js(`(document.querySelector(".app > .main .list")??document.body).dispatchEvent(new KeyboardEvent("keydown",{key:${S(k)},ctrlKey:${ctrl},bubbles:true,cancelable:true}))`);
const invoke = (cmd, args = {}) => js(`window.__TAURI_INTERNALS__.invoke(${S(cmd)},${S(args)})`);
const pref = (k, v) => js(`localStorage.setItem("jupter.${k}",${S(S(v))})`);
const search = async (q) => { await key("k", true); await until(`!!document.querySelector("#search-q")`); await type("#search-q", q); };
const command = async (label) => { await search(`> ${label}`); await click(".hit.cmd", label); await until(`!document.querySelector("#search-q")`); };
const row = (name) => `[data-path=${S(join(dir, name))}]`;
const select = async (name) => { await until(`[...document.querySelectorAll("[data-path]")].some(e=>e.dataset.path===${S(join(dir, name))})`); await click(`.app > .main ${row(name).replaceAll("\\\\", "\\\\")}`); };
const menu = async (name, item) => {
  await select(name);
  await js(`(()=>{const e=document.querySelector(${S(`.app > .main ${row(name)}`)});const r=e.getBoundingClientRect();e.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true,button:2,clientX:r.x+40,clientY:r.y+8}))})()`);
  await click('[data-slot="menu-item"]', item);
};
const reload = async () => { await cdp("Page.reload"); await sleep(500); await until(`!!document.querySelector(".app > .main")`, 20000); await sleep(600); };
const shot = async (n) => { const r = await cdp("Page.captureScreenshot", { format: "png" }); writeFileSync(join(base, `${n}.png`), Buffer.from(r.data, "base64")); };
const has = (p) => existsSync(join(dir, p));
const onDisk = async (f, ms = 8000) => { for (const t = Date.now(); Date.now() - t < ms; await sleep(100)) if (f()) return true; return false; };

let failed = 0;
const only = process.argv.find((a) => a.startsWith("--so="))?.slice(5);
const test = async (name, f) => {
  if (only && !name.includes(only)) return;
  try { await f(); console.log(`ok      ${name}`); }
  catch (e) { failed++; console.log(`FALHOU  ${name}\n        ${e.message}`); await shot(`falha-${failed}`).catch(() => {}); }
  await reload();
};
const ok = (v, msg) => { if (!v) throw new Error(msg); };

put("nota.txt", "olá");
put("cheia/a.txt"); mkdirSync(join(dir, "vazia", "dentro"), { recursive: true });
writeFileSync(join(dir, "segredo.zip"), Buffer.from(ZIP, "base64"));
put("textos/contrato.txt", "O orçamento da reforma foi aprovado");
put("esq/novo.txt", "1"); put("esq/sub/igual.txt", "="); put("dir/sub/igual.txt", "=");
put("esq/mudou.txt", "versão nova"); put("dir/mudou.txt", "velha");
spawnSync("powershell", ["-NoProfile", "-Command", `(Get-Item '${join(dir, "dir", "mudou.txt")}').LastWriteTime = (Get-Date).AddDays(-1)`]);
mkdirSync(join(dir, "entrada")); mkdirSync(join(dir, "saida"));
await until(`!!document.querySelector(".app")`, 20000);
await pref("tabs", { paths: [dir], active: 0 }); await pref("folderPrefs", {}); await pref("view", "list"); await pref("rules", []); await pref("workspaces", []); await pref("dual", null);
await reload();

await test("apagar, desfazer e refazer", async () => {
  await select("nota.txt"); await key("Delete");
  ok(await onDisk(() => !has("nota.txt")), "não foi para a Lixeira");
  await until(text(".job.ops", "Lixeira")); await key("z", true);
  ok(await onDisk(() => has("nota.txt")), "Ctrl+Z não trouxe de volta");
  ok(await until(text(".job.ops", "Desfeito")), "sem o aviso Desfeito"); await key("y", true);
  ok(await onDisk(() => !has("nota.txt")), "Ctrl+Y não refez");
  ok(await until(text(".job.ops", "Refeito")), "sem o aviso Refeito"); await key("z", true);
  ok(await onDisk(() => has("nota.txt")), "não deu para desfazer o refeito");
});

await test("compactado com senha", async () => {
  await menu("segredo.zip", "Extrair aqui");
  ok(await until(`!!document.querySelector("#zip-pw")`), "não pediu a senha");
  await type("#zip-pw", "errada"); await click("button", "Extrair");
  ok(await until(text(".ask-err.on", "Senha incorreta")), "não avisou da senha errada");
  await type("#zip-pw", "certa"); await click("button", "Extrair");
  ok(await onDisk(() => has("segredo/segredo.txt")), "não extraiu");
  ok(readFileSync(join(dir, "segredo/segredo.txt"), "utf8") === "abriu com a senha", "conteúdo errado");
});

await test("pastas vazias", async () => {
  await command("Encontrar pastas vazias");
  ok(await until(text(".dp-path", "vazia")), "não achou a pasta vazia"); await shot("vazias");
  ok(!(await js(text(".dp-path", "cheia"))), "listou pasta com arquivo");
  // só a "vazia": entrada e saida são das regras
  await js(`[...document.querySelectorAll(".dp-row")].filter(r=>!r.textContent.includes("vazia")).forEach(r=>r.click())`);
  await click(".ask-a .btn.primary", "Mandar 1");
  ok(await onDisk(() => !has("vazia")), "não saiu"); ok(has("entrada"), "levou a desmarcada");
});

await test("espaço de trabalho", async () => {
  await command("Salvar espaço de trabalho"); await until(`!!document.querySelector("#ws-name")`);
  await type("#ws-name", "Obra"); await click(".ask-a .btn.primary", "Salvar");
  await command("Nova aba"); ok(await until(`document.querySelectorAll('[role="tab"]').length===2`), "não abriu a aba");
  await command("Abrir espaço: Obra"); ok(await until(`document.querySelectorAll('[role="tab"]').length===1`), "não voltou às abas salvas");
  await command("Voltar às abas de antes"); ok(await until(`document.querySelectorAll('[role="tab"]').length===2`), "não voltou às abas de antes");
  await pref("tabs", { paths: [dir], active: 0 });
});

await test("muitas abas", async () => {
  await pref("tabs", { paths: Array(40).fill(dir), active: 39 }); await reload();
  ok(await until(`document.querySelectorAll('[role="tab"]').length===40`), "não abriu as 40 abas"); await shot("muitas-abas");
  const inside = (sel) => js(`(()=>{const r=document.querySelector(${S(sel)}).getBoundingClientRect();return r.width>0&&r.left>=0&&r.right<=innerWidth+1})()`);
  ok(await inside(".winctl"), "os botões da janela saíram da tela"); ok(await inside(".newtab"), "o botão de nova aba saiu da tela");
  ok(await inside(".tab[data-selected]"), "a aba ativa não está visível");
  await js(`document.querySelector(".tabs").dispatchEvent(new WheelEvent("wheel",{deltaY:-99999,bubbles:true}))`);
  ok(await until(`document.querySelector(".tabs").scrollLeft===0`), "a roda do mouse não rola as abas");
  await pref("tabs", { paths: [dir], active: 0 });
});

await test("tema pelo Ctrl+K", async () => {
  await command("Tema: Preto puro");
  ok(await until(`getComputedStyle(document.documentElement).getPropertyValue("--bg").trim()==="#000000"`), "o tema não mudou");
  await command("Tema: Jupter");
});

await test("índice de conteúdo e texto de imagem", async () => {
  const png = await js(`(()=>{const c=document.createElement("canvas");c.width=900;c.height=200;const x=c.getContext("2d");x.fillStyle="#fff";x.fillRect(0,0,900,200);x.fillStyle="#000";x.font="48px Arial";x.fillText("Recibo de pagamento",40,110);return c.toDataURL("image/png").split(",")[1]})()`);
  writeFileSync(join(dir, "textos", "print.png"), Buffer.from(png, "base64"));
  await invoke("set_content_folder", { path: join(dir, "textos"), on: true });
  for (let i = 0; i < 100 && !(await invoke("content_folders")).some((f) => f.path === join(dir, "textos") && f.state === "ready"); i++) await sleep(200);
  await search("conteúdo:ORCAMENTO da ref"); ok(await until(text(".hit", "contrato.txt")), "não achou pelo texto do arquivo"); await shot("conteudo");
  await type("#search-q", "conteúdo:recibo de pag"); ok(await until(text(".hit", "print.png")), "não achou pelo texto da imagem");
  put("textos/novo.txt", "jabuticaba madura");
  await sleep(4000); await type("#search-q", "conteúdo:jabuticaba"); ok(await until(text(".hit", "novo.txt")), "arquivo novo não entrou no índice");
  await key("Escape");
});

await test("Configurações do índice e das regras", async () => {
  await key(",", true); ok(await until(text(".set-content li", "textos")), "a pasta não aparece na lista");
  await js(`document.querySelector(".set-content").scrollIntoView({block:"center"})`); await sleep(300); await shot("config-indice");
  await js(`[...document.querySelectorAll("h3")].find(h=>h.textContent==="Regras automáticas").scrollIntoView()`); await sleep(300); await shot("config-regras");
  await js(`document.querySelector(".set-content .ib").click()`); ok(await until(`!document.querySelector(".set-content li")`), "não tirou a pasta");
  await sleep(1500); ok((await invoke("search", { opts: { query: "", content: "jabuticaba" } })).total === 0, "o texto continuou no índice");
});

await test("comparar pastas", async () => {
  await pref("tabs", { paths: [join(dir, "esq")], active: 0 }); await pref("dual", { other: { paths: [join(dir, "dir")], active: 0 }, right: false }); await reload();
  await command("Comparar os dois painéis");
  ok(await until(text(".sy-row", "mudou.txt")), "não mostrou a diferença"); await shot("comparar");
  ok(!(await js(text(".sy-row", "igual.txt"))), "mostrou arquivo igual");
  await click(".ask-a .btn.primary", "Copiar 2");
  ok(await onDisk(() => has("dir/novo.txt") && readFileSync(join(dir, "dir/mudou.txt"), "utf8") === "versão nova"), "não copiou");
  ok(await until(text(".job.ops.ok", "copiados")), "terminou com erro"); await key("z", true);
  ok(await onDisk(() => !has("dir/novo.txt") && has("dir/mudou.txt") && readFileSync(join(dir, "dir/mudou.txt"), "utf8") === "velha"), "Ctrl+Z não devolveu a versão antiga");
  await until(text(".job.ops", "Desfeito")); await key("y", true);
  ok(await onDisk(() => has("dir/novo.txt") && has("dir/mudou.txt") && readFileSync(join(dir, "dir/mudou.txt"), "utf8") === "versão nova"), "Ctrl+Y não refez");
  ok(readdirSync(join(dir, "dir")).length === 3, `sobrou arquivo: ${readdirSync(join(dir, "dir"))}`);
  await pref("dual", null); await pref("tabs", { paths: [dir], active: 0 });
});

await test("regra automática", async () => {
  await pref("rules", [{ id: "1", on: true, folder: join(dir, "entrada"), exts: "pdf", text: "", dest: join(dir, "saida") }]); await reload(); await sleep(800);
  put("entrada/baixado.crdownload", "%PDF"); put("entrada/outro.txt"); await sleep(300);
  put("entrada/conta.pdf", "%PDF");
  ok(await onDisk(() => has("saida/conta.pdf")), "não moveu"); ok(has("entrada/outro.txt") && has("entrada/baixado.crdownload"), "moveu o que não devia");
  await until(text(".job.ops", "Regra:")); await key("z", true);
  ok(await onDisk(() => has("entrada/conta.pdf")), "Ctrl+Z não devolveu"); await sleep(3500);
  ok(has("entrada/conta.pdf"), "a regra moveu de novo o que foi desfeito");
  await pref("rules", []);
});

if (errors.length) { failed++; console.log(`FALHOU  erros na página\n        ${errors.join("\n        ")}`); }
// tira da Lixeira só o que saiu da pasta deste teste
const mine = (await invoke("recycle_list")).filter((i) => i.original.toLowerCase().startsWith(base.toLowerCase())).map((i) => i.id);
if (mine.length) await invoke("recycle_purge", { ids: mine });
ws.close();
if (app) { spawnSync("taskkill", ["/pid", String(app.pid), "/t", "/f"], { stdio: "ignore" }); await sleep(1500); }
if (failed || keep) console.log(`Capturas em ${base}`);
else rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
console.log(failed ? `${failed} com problema` : "tudo certo");
process.exit(failed ? 1 : 0);
