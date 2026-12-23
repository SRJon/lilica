#!/usr/bin/env bash
# Sobe web, API e banco nesta máquina, com as imagens de produção.
#
# Uso: scripts/local.sh subir     constrói e sobe em http://127.0.0.1:8090
#      scripts/local.sh conta     cria a conta de teste, uma vez por banco
#      scripts/local.sh parar     para e guarda os dados
#      scripts/local.sh apagar    para e apaga os dados deste ambiente
#
# LILICA_WEB_PORTA troca a porta. Só para teste: as senhas daqui são públicas.
set -euo pipefail

raiz="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
porta="${LILICA_WEB_PORTA:-8090}"
# As variáveis do ambiente vencem o infra/.env da máquina.
export LILICA_WEB_PORTA="$porta" LILICA_URL_PUBLICA="http://127.0.0.1:$porta" LILICA_COOKIE_SEGURO=false
export LILICA_API_IMAGEM=lilica-local-api LILICA_WEB_IMAGEM=lilica-local-web
export LILICA_DB_SENHA=somenteLocal LILICA_FCM_CREDENCIAL='' LILICA_BACKUP_CHAVE_PUBLICA=pendente
compor() { docker compose -p lilica-local -f "$raiz/infra/compose.prod.yml" "$@"; }

case "${1:-}" in
  subir)
    # Uma imagem por vez, por causa da memória.
    docker build --tag "$LILICA_API_IMAGEM" "$raiz/backend"
    docker build --tag "$LILICA_WEB_IMAGEM" "$raiz/app"
    compor up --detach --no-build --wait web
    echo "no ar: $LILICA_URL_PUBLICA"
    ;;
  conta)
    printf '%s' 'senha-de-teste' | compor exec -T api api criar-responsavel \
      --telefone 11900000001 --nome 'Marina Valdoreste' --paciente 'Dona Lúcia'
    echo 'telefone 11900000001, senha senha-de-teste'
    ;;
  parar) compor down ;;
  apagar) compor down --volumes ;;
  *)
    echo 'uso: scripts/local.sh subir | conta | parar | apagar' >&2
    exit 2
    ;;
esac
