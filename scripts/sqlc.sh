#!/usr/bin/env bash
# Executa o `sqlc` num container de versão fixa, com `backend/` como pasta de trabalho.
#
# Uso: scripts/sqlc.sh <args>      ex.: scripts/sqlc.sh generate
#
# O container não tem rede: o `generate` lê o schema das migrations, sem banco.
set -euo pipefail

IMAGEM='sqlc/sqlc:1.31.1@sha256:70f53171d27b2424e9358869975455a6e955a5aa8e58a998a270a6e34e525537'

if [ "$#" -eq 0 ]; then
  echo 'uso: scripts/sqlc.sh <args do sqlc>' >&2
  exit 2
fi

raiz="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
mkdir -p "$raiz/backend"

exec docker run --rm --label lilica.papel=sqlc \
  --user "$(id -u):$(id -g)" \
  --cap-drop ALL --security-opt no-new-privileges \
  --network none --memory 512m --cpus 2 \
  --tmpfs /tmp --env HOME=/tmp \
  --volume "$raiz/backend:/src" --workdir /src \
  "$IMAGEM" "$@"
