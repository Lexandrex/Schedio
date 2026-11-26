# Pôster do Demo Day

Pôster do Schedio Drasis no formato do [guia do Portfolio Playbook](https://github.com/CatolicaSC-Portfolio/The-Portfolio-Playbook/blob/main/demoday/guia_poster.md):
A0 retrato (841 x 1189 mm), Arial, nenhum texto abaixo de 20 pt, cabeçalho e
rodapé com as faixas vermelhas do template.

| Arquivo | O que é |
|---|---|
| `poster.html` | a fonte: todo o texto, os diagramas (SVG feito à mão) e o layout |
| `poster-schedio-drasis.pdf` | o PDF para impressão, gerado do HTML |
| `img/` | logo da Católica SC (ampliado do template), QR codes e capturas do app |

## Regerar o PDF

Depois de editar o `poster.html`, no PowerShell, a partir da raiz do repositório:

```powershell
& "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe" --headless=new --no-pdf-header-footer --print-to-pdf="$PWD\docs\poster\poster-schedio-drasis.pdf" "file:///$($PWD -replace '\\','/')/docs/poster/poster.html"
```

O `@page` do HTML já define o tamanho A0; o PDF sai com uma página de 841 x 1189 mm.

## De onde vêm os números

- **449 testes, 91,5% / 73,9% de cobertura**: `npm run test:coverage` de 26/11/2026
  (136 unitários + 132 de API + 181 de componente). Rode de novo antes de imprimir.
- **~6 min de deploy e rollback**: tabela de execuções em `docs/deploy.md`.
- **85,7% e 100%**: a enquete do RFC (README, seção 1.2).

## As capturas de tela

`img/editor.png` e `img/leitor-palco.png` são o app de verdade (Vite local) abrindo
a "Historia de poderes", com a API e o WebSocket simulados no navegador, sem gravar
nada no banco. Para trocar, basta substituir as imagens mantendo a proporção 16:9 do
editor.
