# Jupter Explorer

Explorador de arquivos pessoal para **Windows 10/11**, feito com Tauri 2 + React. É para ver, organizar e converter arquivos, e a prioridade é a rapidez da busca.

## O que faz

- **Navegar pastas.** A lista em colunas é virtualizada e aguenta milhares de itens. Tem abas (Ctrl+T, Ctrl+W, Ctrl+Tab), fixados, recentes, discos com espaço livre e filtro da pasta. A pasta aberta é observada ao vivo e destaca arquivos novos. Dá para escolher linhas confortáveis ou compactas, ou ver em grade com miniaturas.
- **Endereço e preferências.** Ctrl+L (ou Alt+D, F4, ou clique no espaço livre das migalhas) abre o endereço para digitar ou colar um caminho, inclusive de rede (`\\pc\pasta`); caminho de arquivo abre a pasta dele com o arquivo selecionado. Ordem e vista (lista ou grade) ficam lembradas por pasta. Ctrl+H mostra os itens ocultos e de sistema, esmaecidos.
- **Compactados e tamanho de pasta.** Extrair ZIP, 7z, tar e tar.gz numa pasta nova ao lado e compactar a seleção em ZIP, com progresso, Cancelar e Ctrl+Z. ZIP e 7z com senha perguntam a senha. A prévia de uma pasta soma o tamanho dela sob demanda.
- **Organizar arquivos.** Nova pasta (Ctrl+Shift+N, já abrindo o renomear), recortar, copiar e colar (Ctrl+X/C/V, também entre abas), renomear (F2; vários de uma vez substituindo texto ou expressão regular com grupos `$1`, numerando com dígitos fixos, pela data da foto (EXIF, senão a de modificação) num formato escolhido ou trocando maiúsculas e minúsculas, com prévia ao vivo e nomes repetidos marcados) e mover para a Lixeira (Delete). Nada é apagado de vez: apagar vai para a Lixeira do Windows, e Ctrl+Z desfaz a última operação (devolve da Lixeira, desfaz o renomear, devolve o que foi movido, e manda cópias para a Lixeira); Ctrl+Y refaz. O histórico (Ctrl+Shift+Z, o relógio na barra ou Ctrl+K → "Histórico de operações") lista as últimas 50 operações com hora e itens e desfaz qualquer uma, desde que os arquivos ainda estejam onde ela os deixou; se não estiverem, diz o porquê. Mover ou apagar vários itens pede confirmação.
- **Navegação extra.** Espaço abre a prévia em tela cheia (← e → passam de arquivo, Enter abre, Esc fecha). A lateral tem a árvore de pastas, carregada sob demanda, e a seta entre as migalhas lista as subpastas daquele nível. O endereço aceita `%APPDATA%`, `%USERPROFILE%`, `%TEMP%` e `~`. O clique direito numa aba duplica ou abre em nova janela, e arrastar a aba para fora da janela também a solta numa janela nova. O menu da área vazia abre o terminal na pasta (Windows Terminal, ou PowerShell).
- **Dois painéis e colunas.** F3 liga dois painéis lado a lado, cada um com suas abas e com a ordem e a vista lembradas da pasta; Tab ou um clique troca o painel ativo (o clique já seleciona, o duplo abre e o direito mostra o menu). F5/F6 copiam/movem a seleção para a pasta do outro, como no Total Commander; Ctrl+R atualiza a pasta em qualquer modo. A vista em colunas (ao lado de lista e grade) mostra as pastas encadeadas: → entra, ← sobe.
- **Colunas, grupos e conflitos.** Em "Colunas e grupos" dá para ligar Criado, Dimensões e Duração (clicar no cabeçalho ordena por elas também) e "Tamanho das pastas" (soma só as pastas que estão na tela, uma por vez) e agrupar por tipo, data ou tamanho, na lista e na grade (na grade, pelo menu "Ordenar por"). Nome repetido ao colar ou mover pergunta: substituir (o antigo vai para a Lixeira), pular ou manter os dois, com "aplicar a todos"; pasta com pasta também oferece "Mesclar", que junta o conteúdo e pergunta de novo pelos arquivos repetidos, e Ctrl+Z desfaz tudo. A Lixeira do Windows abre dentro do app (item "Lixeira" na lateral ou Ctrl+K → "Abrir a Lixeira") para restaurar ou apagar de vez. Preferências mudadas numa janela valem na hora nas outras janelas do app.
- **Espaço e duplicados.** Clique direito numa pasta (ou na área vazia, para a pasta atual; na raiz, o disco inteiro) ou Ctrl+K: "Analisar espaço" varre em segundo plano, com progresso e Cancelar, e mostra um mapa de retângulos com cores por tipo (clicar numa pasta entra nela, a migalha volta) e os maiores arquivos ao lado, com Abrir, Mostrar na pasta e Mandar para a Lixeira. "Encontrar duplicados" compara por tamanho, depois pelo começo do arquivo e por fim pelo SHA-256, agrupa as cópias e já marca todas menos a mais antiga, a mais nova ou a que está num caminho escolhido; o resto vai para a Lixeira, e Ctrl+Z traz de volta. "Encontrar pastas vazias" lista as pastas sem nenhum arquivo dentro (as ocultas e de sistema contam como conteúdo) e manda as marcadas para a Lixeira.
- **Comparar e sincronizar pastas.** Com dois painéis, Ctrl+K → "Comparar os dois painéis" (com um só, "Comparar esta pasta com outra") mostra o que falta ou difere. Você escolhe o sentido (atualizar a direita, a esquerda ou os dois lados) e desmarca o que não quiser. Só copia, nunca apaga: o arquivo substituído vai para a Lixeira, e Ctrl+Z desfaz tudo. O que cobriria um arquivo mais novo vem desmarcado. Vale para pastas do computador e da rede; em disco sem Lixeira a versão antiga fica no lugar e a cópia avisa.
- **Regras automáticas.** Em Configurações, "quando um arquivo novo aparecer nesta pasta, com estas extensões ou este texto no nome, mover para aquela". Vale com o Jupter aberto, espera o download terminar, nunca sobrescreve, fica no histórico e desfaz com Ctrl+Z. "Aplicar agora" move o que já está na pasta.
- **Espaços de trabalho.** Ctrl+K → "Salvar espaço de trabalho…" guarda as abas e os dois painéis com um nome; "Abrir espaço: …" traz tudo de volta, e "Voltar às abas de antes" desfaz a troca.
- **Servidor SFTP e celular.** "Conectar servidor SFTP", em Discos, abre um servidor como pasta, com senha ou chave SSH (guardada no Gerenciador de Credenciais do Windows); celular e câmera ligados por USB (MTP) aparecem sozinhos. Lá não há Lixeira: apagar é de vez e pede confirmação, e nome repetido nunca sobrescreve. O celular ainda não foi testado com aparelho real.
- **Etiquetas e buscas salvas.** Clique direito → Etiquetas marca itens com 7 cores (nomes editáveis), mostradas como bolinhas na lista e na grade. As etiquetas ficam só no app, sem alterar o arquivo. Cada cor e cada busca salva (Ctrl+K → "Salvar esta busca") aparecem na lateral e abrem como pasta. No Ctrl+K, `etiqueta:<cor ou nome>` filtra e combina com tamanho e data (`etiqueta:azul >100mb modificado:semana`). Renomear ou mover um item por fora do app, mesmo com ele fechado, leva a etiqueta junto: ela guarda o id do arquivo no NTFS e acha o caminho novo ao abrir a pasta da etiqueta ou buscar. Se o disco trocar de letra, ela acha o disco pelo número de série. Arquivo levado para outro disco é reencontrado pelo nome e pelo tamanho quando só um arquivo no índice bate com os dois (pastas e etiquetas de antes desta versão não). Em pasta de rede ela procura o item em segundo plano, por até 5 minutos.
- **Ações rápidas.** No clique direito: girar imagens 90°, juntar PDFs, imagens em um PDF, usar como papel de parede e comparar dois arquivos (diff se forem texto até 2 MB). O resultado é arquivo novo ao lado, com Desfazer. A prévia calcula SHA-256 e MD5 sob demanda (clique copia).
- **Configurações (Ctrl+,).** Também pela engrenagem na lateral ou pelo Ctrl+K: temas (8 prontos ou os seus, um para o Windows claro e outro para o escuro), vista das pastas novas, ocultos, prévia, dois painéis, altura das linhas, grupos e colunas, busca instantânea e índice por disco, nomes das etiquetas, atalhos (trocar gravando a tecla, com aviso de conflito e Restaurar), ações personalizadas, explorador padrão e atualizações.
- **Temas.** "Criar tema" abre o editor no lugar da prévia, com o app mudando ao lado: cores de fundo, destaque e texto, gradiente ou imagem de fundo, transparência, fonte, tamanho do texto e cantos. Avisa quando a cor fica difícil de ler e ajusta para você. No `⋯` de cada tema seu: editar, duplicar, apagar e exportar para um arquivo `.json` (sem a imagem de fundo), que "Importar…" lê em outra máquina.
- **Ações personalizadas.** Nas Configurações, cada ação tem nome, extensões (`*` para todas, `pasta` para pastas) e comando com `%f` (o arquivo) e `%d` (a pasta dele); ela aparece no clique direito desses tipos. O programa roda direto, sem shell, com cada argumento separado; se não abrir ou terminar logo com erro, a faixa de baixo avisa.
- **Clique direito e arrastar.** O menu de contexto abre, abre com…, converte, copia o caminho, fixa, mostra no Explorer e abre as Propriedades do Windows. **Mais opções** abre o menu do Windows (7-Zip, antivírus etc.) para os itens selecionados da mesma pasta. **Abrir com** lista os programas associados à extensão (também na prévia). Arquivos sem prévia própria (PSD, CAD…) mostram a miniatura do Windows na prévia e na grade. Arquivos arrastados para outro programa (Explorer, Discord, VS Code) vão como cópia, nunca movidos. Segurar um arquivo arrastado por ~0,7 s sobre uma pasta (na lista, na grade, nas colunas, na árvore, nas migalhas ou na lateral) abre a pasta, e o arrasto continua.
- **Git.** Numa pasta dentro de um repositório git, a lista e a grade marcam ao lado do nome os arquivos modificados (M), novos (N) e ignorados (I), com um ponto nas pastas que têm mudanças dentro, e a barra de status mostra a branch. Lido pelo `git` instalado, com prazo de 1,5 s; sem git, nada aparece.
- **Buscar em todos os discos (Ctrl+K).** Busca por nome e caminho, sem diferenciar maiúsculas nem acentos, com filtros por tipo e por disco e o tempo da busca visível. Filtros digitados junto do texto: `>100mb`, `<1kb`, `ext:jpg,png`, `modificado:hoje`, `modificado:semana`, `modificado:mês`. `conteúdo:` no fim procura o resto do texto dentro dos arquivos (`d:\notas\ conteúdo:senha do wifi`): arquivos de texto (UTF-8 ou UTF-16), PDF, Word (.docx e .doc), Excel, PowerPoint (.pptx) e OpenDocument até 16 MB, entre os 5.000 primeiros nomes que casam com o que vem antes; cada resultado mostra o trecho onde o texto aparece. PDF escaneado é lido pelo reconhecimento de texto do Windows (20 primeiras páginas); se forem muitos, o painel avisa quantos faltaram e repetir a busca lê mais. Em Configurações → Busca, "Incluir pasta…" deixa o texto de uma pasta pronto: a busca nela responde na hora, sem limite de candidatos, acha também o texto de imagens (prints, fotos de recibo) e acompanha as mudanças; `conteúdo:` sozinho procura só nessas pastas. O texto de imagens e PDFs lidos fica guardado sem criptografia em `%LOCALAPPDATA%\Jupter\ocr` e é apagado após 90 dias sem uso; o das pastas incluídas fica em `conteudo.db`, ao lado, até você tirar a pasta. Junto de `etiqueta:` procura só nos itens da etiqueta (`etiqueta:trabalho conteúdo:contrato`). Começando com `>`, o painel lista comandos (nova aba, ir para Downloads, trocar o tema, mostrar a prévia, desfazer…).
  - Sem o serviço, o app varre os discos em segundo plano e salva o índice em `%LOCALAPPDATA%\Jupter\index`.
  - Com o serviço `jupter-indexer` ativado pelo botão "Ativar busca instantânea" (pede admin uma vez), a MFT do NTFS é lida e o USN journal mantém o índice em dia.
  - O Google Drive para computador (unidade "Google Drive", em geral G:) aparece na lateral com ícone de nuvem e funciona como qualquer pasta, mas fica fora do índice, para não listar a nuvem inteira pela rede. Sem ele, o botão "Conectar Google Drive" em Discos abre o app ou a página de download.
  - O iCloud para Windows não cria unidade: a pasta `iCloudDrive` do usuário aparece em Discos como "iCloud Drive". Sem ela, "Conectar iCloud" abre o app na Microsoft Store.
- **Prévia.** Mostra imagem (com "Texto da imagem" para ler e copiar o que está escrito nela), texto e código com destaque, PDF, áudio e vídeo, conteúdo de ZIP/7z/tar, planilhas, Word/Excel/PowerPoint (primeira página pela miniatura do Windows e o documento inteiro como PDF, se o Office estiver instalado), Markdown renderizado (com "Código" para ver o fonte; imagens relativas aparecem, as da internet não), fontes TTF/OTF/WOFF/WOFF2 (nome e amostras de 12 a 56 px), EPUB (capa, título, autor, editora e índice), e-mail .eml (De, Para, Cc, Assunto, Data, corpo em texto e anexos) e hex, com miniaturas do Windows na lista e o botão "Abrir com…".
- **Converter em um clique.** O original nunca é alterado: o resultado é um arquivo novo ao lado, e Desfazer apaga só o que foi gerado. Antes de converter, uma janela oferece as opções do formato: qualidade e tamanho para JPG/WebP/AVIF, tamanho para PNG, trecho e resolução para vídeo. O clique direito na área vazia converte todos os arquivos de um tipo da pasta.

  | De | Para | Com |
  |---|---|---|
  | Imagens (inclui HEIC/AVIF) | JPG, PNG, WebP, AVIF, PDF | crate `image` + WIC do Windows |
  | Vídeo | MP4, WebM, GIF, MP3 | FFmpeg (incluso no instalador) |
  | Áudio | MP3, WAV, FLAC, OGG | FFmpeg |
  | Planilhas | CSV, JSON, PDF | `calamine`; PDF pelo Excel ou LibreOffice |
  | Documentos e apresentações | PDF | Word/PowerPoint ou LibreOffice, se instalados |

## Atalhos

Os da janela e da lista podem ser trocados em Configurações → Atalhos; a tabela mostra os padrões.

| Onde | Tecla | Faz |
|---|---|---|
| Lista | Enter / Backspace | abre / sobe uma pasta |
| Lista | Alt+← / Alt+→ | voltar / avançar |
| Lista | Shift/Ctrl+clique, Ctrl+A | selecionar |
| Lista | Shift+F10 / tecla Menu | menu de contexto |
| Lista | Ctrl+X / Ctrl+C / Ctrl+V | recortar / copiar / colar |
| Lista | F2 / Delete | renomear / mandar para a Lixeira |
| Lista | Espaço | prévia em tela cheia (←/→ passam, Esc fecha) |
| Colunas | → / ← | entrar na pasta / subir |
| Painéis | F3 | ligar / desligar dois painéis |
| Painéis | Tab | trocar o painel ativo |
| Painéis | F5 / F6 | copiar / mover para o outro painel |
| Pasta | Ctrl+R | atualizar (F5 também, com um painel só) |
| Janela | Ctrl+Z / Ctrl+Y | desfazer / refazer a última operação |
| Janela | Ctrl+Shift+Z | histórico de operações |
| Janela | Ctrl+L / Alt+D / F4 | digitar um caminho |
| Janela | Ctrl+Shift+N | nova pasta |
| Janela | Ctrl+H | mostrar / esconder ocultos |
| Janela | Ctrl+P | mostrar / esconder a prévia |
| Janela | Ctrl+, | Configurações |
| Migalhas | seta entre as partes | listar as subpastas daquele nível |
| Abas | Ctrl+T, Ctrl+W, Ctrl+Tab | nova, fechar, próxima |
| Busca | Ctrl+K | abrir |
| Busca | Enter / Ctrl+Enter | abrir / mostrar na pasta |
| Busca | Alt+Enter / Ctrl+Shift+C | mostrar no Explorer / copiar caminho |
| Busca | `>` no começo | comandos |

## Explorador padrão e atualizações

- **Explorador padrão.** No Ctrl+K, o comando "Usar o Jupter como explorador padrão" faz pastas, discos e Win+E abrirem no Jupter (numa aba nova da janela que já está aberta). Mexe só no registro do seu usuário (`HKCU\Software\Classes`), guarda o que havia antes e devolve tudo ao desligar pelo mesmo comando. Só liga no app instalado em Arquivos de Programas.
- **Atualizações.** O app instalado procura versão nova nas releases do GitHub alguns segundos depois de abrir. O botão na barra de título (também no Ctrl+K, "Procurar atualizações") procura na hora; com versão nova, vira o botão que instala e reinicia. As versões são assinadas: o app só aceita um instalador assinado com a chave do projeto.

## Rodar e compilar

Requisitos: [Bun](https://bun.sh), [Rust](https://rustup.rs) e os [pré-requisitos do Tauri](https://tauri.app/start/prerequisites/) para Windows.

```sh
bun install
bun run tauri dev     # app em desenvolvimento (Vite na porta 1430)
bun run release       # instalador assinado + latest.json em target/release/bundle/nsis/
```

O `release` assina com a chave privada em `%USERPROFILE%\.tauri\jupter-updater.key` (fora do repositório; gere uma com `bunx tauri signer generate -w "%USERPROFILE%\.tauri\jupter-updater.key" -p ""`) e no fim mostra o comando `gh release create` para publicar. Ele não publica nada sozinho. O `bun run tauri build` direto falha sem a chave, porque o build gera os artefatos de atualização.

Antes do dev e do build, `scripts/sidecar.mjs` compila o `jupter-indexer` e baixa o FFmpeg uma vez (cerca de 115 MB, com o SHA-256 conferido) para `src-tauri/binaries/`. Se o serviço instalado estiver rodando de `target\debug`, o exe fica travado: no dev o script avisa e segue com o já compilado; para atualizá-lo, pare o serviço (`sc stop jupter-indexer`), rode o dev e religue (`sc start jupter-indexer`).

Testes:

```sh
bun test
cargo test --workspace
bun run teste:tela                                          # abre o app com dados temporários e usa as telas (~1 min depois de compilado)
cargo test --release -p jupter-index -- --include-ignored   # tempo de busca com 1 milhão de itens
```

## Estrutura

- `src/`: interface em React (`shell/` tem as telas, `api/` as chamadas ao Rust).
- `src-tauri/`: o app Tauri (`fs`, `drives`, `watch`, `search`, `preview`, `convert`, `fileops`, `dragout`, `shellopt`, `nav`, `props`, `recycle`, `quick`, `content`, `compare`, `sftp`…).
- `crates/jupter-index/`: o índice de busca e o serviço `jupter-indexer` (`src/bin/indexer.rs`).

## Segurança

- **Serviço.** Roda como SYSTEM (é o que permite ler a MFT) e responde só pelo pipe `\\.\pipe\jupter-index`. O pipe nega acesso pela rede e só aceita o usuário que instalou. O app só ativa o serviço se estiver instalado em Arquivos de Programas. Ele devolve nomes e caminhos de arquivos de todos os usuários do PC, nunca o conteúdo.
- **Interface.** A interface tem CSP própria, e o asset protocol libera só o arquivo que a prévia está mostrando.
- **Arquivos.** Apagar sempre passa pela Lixeira. Copiar ou mover nunca sobrescreve: nome repetido vira "nome (2)". Mover entre discos só apaga a origem depois que a cópia termina.

## Licenças de terceiros

O instalador inclui o [FFmpeg](https://ffmpeg.org), na build "essentials" da gyan.dev, sob a licença GPL v3. Ele é executado como programa separado, e o texto da licença vai em `FFMPEG-LICENSE.txt`, na pasta de instalação.
