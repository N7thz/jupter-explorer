# Jupter Explorer

Explorador de arquivos pessoal para **Windows 10/11**, feito com Tauri 2 + React. É para ver e converter arquivos, não para editá-los, e a prioridade é a rapidez da busca.

## O que faz

- **Navegar pastas.** A lista em colunas é virtualizada e aguenta milhares de itens. Tem abas (Ctrl+T, Ctrl+W, Ctrl+Tab), fixados, recentes, discos com espaço livre e filtro da pasta. A pasta aberta é observada ao vivo e destaca arquivos novos. Dá para escolher linhas confortáveis ou compactas, ou ver em grade com miniaturas.
- **Clique direito e arrastar.** O menu de contexto abre, abre com…, converte, copia o caminho, fixa, mostra no Explorer e abre as Propriedades do Windows. Arquivos arrastados para outro programa (Explorer, Discord, VS Code) vão como cópia, nunca movidos.
- **Buscar em todos os discos (Ctrl+K).** Busca por nome e caminho, sem diferenciar maiúsculas nem acentos, com filtros por tipo e o tempo da busca visível.
  - Sem o serviço, o app varre os discos em segundo plano e salva o índice em `%LOCALAPPDATA%\Jupter\index`.
  - Com o serviço `jupter-indexer` ativado pelo botão "Ativar busca instantânea" (pede admin uma vez), a MFT do NTFS é lida e o USN journal mantém o índice em dia.
- **Prévia.** Mostra imagem, texto e código com destaque, PDF, áudio e vídeo, conteúdo de ZIP/7z/tar, planilhas e hex, com miniaturas do Windows na lista e o botão "Abrir com…".
- **Converter em um clique.** O original nunca é alterado: o resultado é um arquivo novo ao lado, e Desfazer apaga só o que foi gerado.

  | De | Para | Com |
  |---|---|---|
  | Imagens (inclui HEIC/AVIF) | JPG, PNG, WebP, AVIF, PDF | crate `image` + WIC do Windows |
  | Vídeo | MP4, WebM, GIF, MP3 | FFmpeg (incluso no instalador) |
  | Áudio | MP3, WAV, FLAC, OGG | FFmpeg |
  | Planilhas | CSV, JSON, PDF | `calamine`; PDF pelo Excel ou LibreOffice |
  | Documentos e apresentações | PDF | Word/PowerPoint ou LibreOffice, se instalados |

## Atalhos

| Onde | Tecla | Faz |
|---|---|---|
| Lista | Enter / Backspace | abre / sobe uma pasta |
| Lista | Alt+← / Alt+→ | voltar / avançar |
| Lista | Shift/Ctrl+clique, Ctrl+A | selecionar |
| Lista | Shift+F10 / tecla Menu | menu de contexto |
| Janela | Ctrl+P | mostrar / esconder a prévia |
| Abas | Ctrl+T, Ctrl+W, Ctrl+Tab | nova, fechar, próxima |
| Busca | Ctrl+K | abrir |
| Busca | Enter / Ctrl+Enter | abrir / mostrar na pasta |
| Busca | Alt+Enter / Ctrl+Shift+C | mostrar no Explorer / copiar caminho |

## Rodar e compilar

Requisitos: [Bun](https://bun.sh), [Rust](https://rustup.rs) e os [pré-requisitos do Tauri](https://tauri.app/start/prerequisites/) para Windows.

```sh
bun install
bun run tauri dev     # app em desenvolvimento (Vite na porta 1430)
bun run tauri build   # instalador em target/release/bundle/nsis/
```

Antes do dev e do build, `scripts/sidecar.mjs` compila o `jupter-indexer` e baixa o FFmpeg uma vez (cerca de 115 MB, com o SHA-256 conferido) para `src-tauri/binaries/`.

Testes:

```sh
bun test
cargo test --workspace
cargo test --release -p jupter-index -- --include-ignored   # tempo de busca com 1 milhão de itens
```

## Estrutura

- `src/`: interface em React (`shell/` tem as telas, `api/` as chamadas ao Rust).
- `src-tauri/`: o app Tauri (`fs`, `drives`, `watch`, `search`, `preview`, `convert`, `dragout`).
- `crates/jupter-index/`: o índice de busca e o serviço `jupter-indexer` (`src/bin/indexer.rs`).

## Segurança

- **Serviço.** Roda como SYSTEM (é o que permite ler a MFT) e responde só pelo pipe `\\.\pipe\jupter-index`. O pipe nega acesso pela rede e só aceita o usuário que instalou. O app só ativa o serviço se estiver instalado em Arquivos de Programas. Ele devolve nomes e caminhos de arquivos de todos os usuários do PC, nunca o conteúdo.
- **Interface.** A interface tem CSP própria, e o asset protocol libera só o arquivo que a prévia está mostrando.

## Licenças de terceiros

O instalador inclui o [FFmpeg](https://ffmpeg.org), na build "essentials" da gyan.dev, sob a licença GPL v3. Ele é executado como programa separado, e o texto da licença vai em `FFMPEG-LICENSE.txt`, na pasta de instalação.
