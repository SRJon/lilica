# Lições

## Correções

### 2026-12-23: controle testado com três itens e com roteiro

- **O que houve:** o campo de hora pedia os dois-pontos à mão. Com o campo vazio, os botões de menos e mais ficavam desabilitados. "Dar entrada" listava os remédios em botões, sem busca.
- **Por quê:** os testes preenchiam a hora já pronta, e a lista do simulado tem poucos remédios. Ninguém digitou tecla por tecla.
- **Regra:** campo com formato escreve o separador sozinho. Lista de escolha que cresce com o uso nasce com busca. O roteiro de navegador digita tecla por tecla, e não com `fill`.
- **Virou:** `mascararHora` em `app/src/formato/tempo.ts`, `Relogio` e a busca em `Remedios.tsx`, com teste.
