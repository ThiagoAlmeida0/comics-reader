# comics-reader (Leitor de quadrinhos)

Leitor de HQs offline para Windows (CBR e CBZ), feito com Tauri.

## Baixar o instalador
Vá em [Releases](https://github.com/ThiagoAlmeida0/comics-reader/releases/latest) e baixe o `.exe`.
O instalador não é assinado: o Windows pode mostrar o aviso do SmartScreen.

Para publicar uma versão nova, aumente `version` em `src-tauri/tauri.conf.json` e envie para o `main`.

## O que faz
- Biblioteca com pastas e capas, busca, filtro e ordenação
- Favoritos (HQ e página) e "Lendo recentemente"
- Encaixe por altura, largura ou ambos; uma página, duas páginas ou contínuo; modo mangá
- Zoom: botões no menu, Ctrl + rolagem ou teclas + - 0; arraste para mover a página
- Setas (inclusive cima/baixo) e PageUp/PageDown viram a página, mesmo com zoom; clicar nas bordas também
- F (tela cheia), Esc (voltar)

## Desenvolvimento
`src/` é a interface (sem framework). `src-tauri/` é a parte em Rust.
`cargo test --manifest-path src-tauri/Cargo.toml` roda os testes; `tauri dev` abre o app.
