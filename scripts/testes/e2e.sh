#!/usr/bin/env bash
# A família inteira no navegador, contra a API real. Sobe o Compose num projeto
# próprio, sem credencial do FCM, e apaga tudo no fim.
#
# Uso: scripts/testes/e2e.sh [argumentos do Playwright]
# LILICA_E2E_SAIDA guarda a captura e o rastro de cada caso que falha.
set -euo pipefail

raiz="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
id="lilica-teste-e2e-$$"
base="$(mktemp -d)"
playwright=1.65.0

# As variáveis do ambiente vencem o infra/.env da máquina.
export LILICA_API_IMAGEM="$id-api" LILICA_WEB_IMAGEM="$id-web"
# O navegador entra na rede do container web. Em 127.0.0.1 ele trata a página
# como segura, igual ao HTTPS da produção.
export LILICA_WEB_PORTA=0 LILICA_URL_PUBLICA=http://127.0.0.1:8080 LILICA_COOKIE_SEGURO=false
export LILICA_FCM_CREDENCIAL='' LILICA_BACKUP_CHAVE_PUBLICA=pendente
LILICA_DB_SENHA="$(openssl rand -hex 16)"
export LILICA_DB_SENHA

compor() { docker compose --progress quiet -p "$id" -f "$raiz/infra/compose.prod.yml" "$@"; }
# shellcheck disable=SC2329 # chamada pelo trap
limpar() {
  docker rm --force "$id-navegador" >/dev/null 2>&1 || true
  compor down --volumes >/dev/null 2>&1 || true
  docker rmi "$id-api" "$id-web" >/dev/null 2>&1 || true
  rm -rf "$base"
}
trap limpar EXIT

# Uma imagem por vez, por causa da memória.
for peca in api:backend web:app; do
  if ! docker build --tag "$id-${peca%%:*}" "$raiz/${peca#*:}" >"$base/build" 2>&1; then
    tail -n 30 "$base/build"
    echo "FALHOU  a imagem ${peca%%:*} não constrói"
    exit 1
  fi
done
if ! compor up --detach --no-build --wait --wait-timeout 180 web; then
  compor logs --tail 30
  echo 'FALHOU  o ambiente não sobe'
  exit 1
fi

LILICA_E2E_SENHA="$(openssl rand -hex 12)"
export LILICA_E2E_SENHA # pelo ambiente, e não na linha de comando do Docker
printf '%s' "$LILICA_E2E_SENHA" | compor exec -T api api criar-responsavel \
  --telefone 11900000001 --nome 'Marina Valdoreste' --paciente 'Dona Lúcia' >/dev/null

docker create --name "$id-navegador" --init --ipc=host --network "container:$(compor ps --quiet web)" \
  --workdir /prova --env LILICA_E2E_SENHA --env CI=1 --env npm_config_update_notifier=false \
  "mcr.microsoft.com/playwright:v$playwright-noble" \
  bash -c 'npm install --silent --no-save --no-audit --no-fund "@playwright/test@$0" &&
    exec npx playwright test --workers=1 --reporter=list --output=/prova/saida "$@"' \
  "$playwright" "$@" >/dev/null
docker cp --quiet "$raiz/scripts/testes/e2e.spec.mjs" "$id-navegador:/prova/e2e.spec.mjs"

codigo=0
docker start --attach "$id-navegador" || codigo=$?
if [ "$codigo" -ne 0 ]; then
  compor logs --tail 20 api
  if [ -n "${LILICA_E2E_SAIDA:-}" ]; then
    mkdir -p "$LILICA_E2E_SAIDA"
    docker cp --quiet "$id-navegador:/prova/saida/." "$LILICA_E2E_SAIDA" || true
    echo "capturas em $LILICA_E2E_SAIDA"
  fi
fi
exit "$codigo"
