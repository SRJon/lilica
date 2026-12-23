# Lilica - cuidado com idoso

App para a família e as cuidadoras acompanharem juntas o cuidado de uma pessoa idosa. Ele reúne registros com autor e hora, doses, estoque de remédios e avisos.

| Peça | Escolha |
|---|---|
| Backend | Go |
| Banco | PostgreSQL 17 |
| Web e APK | Expo |
| Deploy | Docker Compose, atrás do Nginx do servidor |

## Pastas

| Pasta | Conteúdo |
|---|---|
| `backend/` | API em Go, com um pacote por assunto |
| `app/` | App em Expo, que gera a web e o APK |
| `infra/` | Compose, backup e arquivos do servidor |
| `scripts/` | Comandos de desenvolvimento, testes e operação |
| `docs/` | Spec, plano, direção visual e manuais |

## Documentação

| Caminho | Conteúdo |
|---|---|
| `docs/specs/` | Spec em HTML para leitura humana, e a spec de máquina derivada dela |
| `docs/plans/` | Plano de implementação e progresso |
| `docs/operacao/instalacao.md` | Instalação, primeira conta, atualização e volta |
| `docs/operacao/backup.md` | Backup, conferência e restauração |
| `docs/operacao/firebase.md` | Push na API, na web e no APK |
| `docs/operacao/apk.md` | Chave, segredos e geração do APK |
| `docs/geth/` | Revisão adversarial da spec |
| `docs/licoes.md` | Correções e lições do projeto |

## Comandos

Backend e infra só precisam de Docker e git. O app precisa também do Node 24.

| Comando | Efeito |
|---|---|
| `scripts/go.sh <args>` | Executa o `go` em container, na pasta `backend/` |
| `scripts/sqlc.sh <args>` | Executa o `sqlc` em container, na pasta `backend/` |
| `scripts/testar-backend.sh [pacotes] [-- flags]` | Sobe um PostgreSQL descartável e executa `go vet` e `go test` |
| `scripts/verificar-segredos.sh` | Procura segredo no histórico e na árvore |
| `scripts/testar-verificar-segredos.sh` | Prova que a verificação acusa um segredo plantado |
| `docker compose --env-file .env -f infra/compose.dev.yml up -d --wait` | Sobe o banco de desenvolvimento. Antes, copie `.env.example` para `.env` e preencha a senha |
| `scripts/local.sh subir` | Sobe web, API e banco em `http://127.0.0.1:8090`, com senhas de teste. `conta` cria a conta, `parar` guarda os dados e `apagar` remove |
| `docker compose -f infra/compose.prod.yml up -d --build --wait` | Constrói e sobe web, API, banco e backup. Antes, copie `infra/.env.example` para `infra/.env` e preencha os valores obrigatórios |

## Testes

| Frente | Comando |
|---|---|
| Backend | `scripts/testar-backend.sh` |
| App | `npm ci --prefix app && npm --prefix app test && npm --prefix app run tipos` |
| Subida por um comando | `scripts/testes/compose.sh` |
| Backup | `scripts/testes/backup.sh` |
| Manual, backup e restauração com dados da API | `scripts/testes/restauracao.sh` |
| A família no navegador, contra a API real | `scripts/testes/e2e.sh` |
| Preparo do servidor | `scripts/testes/preparar.sh` |
| Deploy no servidor | `scripts/testes/implantar.sh` |
| Segredos | `scripts/testar-verificar-segredos.sh && scripts/verificar-segredos.sh` |
