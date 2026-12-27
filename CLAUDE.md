# Jupter Explorer

Explorador de arquivos para Windows 10/11: Tauri 2 (Rust) + React 19 + Vite + TypeScript, com Bun. O que o app faz e os atalhos estão no `README.md`; decisões e fases, no `PLANO.md` (local, fora do git); visual em `DESIGN.md` e `src/tokens.css`.

## Comandos

- `bun run tauri dev`: app em desenvolvimento (Vite na porta **1430**; a 1420 é do projeto Termo)
- `bun test`: testes do front (`src/**/*.test.ts`)
- `bunx tsc --noEmit -p .`: typecheck do front (~15 s)
- `cargo test --workspace`: testes do Rust. Com "Acesso negado" no build script (serviço `jupter-indexer` rodando de `target\debug`), use `TAURI_CONFIG='{"bundle":{"externalBin":[]}}'`
- `bun run teste:tela`: abre o app com perfil e dados temporários e testa as telas (~1 min depois de compilado; feche o `tauri dev` antes)
- `cargo test --release -p jupter-index -- --include-ignored`: tempo de busca com 1 milhão de itens
- `bun run release`: instalador assinado (precisa da chave em `%USERPROFILE%\.tauri`; não rode sem pedirem)

## Onde fica o quê

- `src/shell/`: telas e lógica do front; a lógica pura fica em `.ts` com teste ao lado (`tabs.ts` + `tabs.test.ts`)
- `src/api/<área>.ts`: wrappers tipados de `invoke` para os comandos Rust da mesma área em `src-tauri/src/<área>.rs`
- Comando Rust novo: registrar em `generate_handler!` no `src-tauri/src/lib.rs` e, se precisar de permissão, em `src-tauri/capabilities/`
- `crates/jupter-index/`: índice e busca em todos os discos (serviço `jupter-indexer` com MFT/USN)

## Regras do projeto

- Nada é apagado de vez: apagar vai para a Lixeira, e toda operação de arquivo tem Ctrl+Z. Conversão nunca altera o original; gera arquivo novo ao lado.
- Textos da interface, comentários e mensagens de commit em português (commits no estilo `feat: ...`).
- O código Rust **não** está formatado com rustfmt: não rode `cargo fmt` no projeto todo (reformataria ~236 trechos e misturaria com o trabalho de outras sessões).
- Várias sessões costumam trabalhar aqui ao mesmo tempo: commite só os arquivos que você alterou (sem `git add -A`).
- Antes de dizer que terminou: `bun test` e o typecheck passando; se mexeu em Rust, `cargo test --workspace`.
