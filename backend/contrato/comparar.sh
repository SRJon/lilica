#!/usr/bin/env bash
# Compara as rotas do binário com as de docs/api/openapi.yaml.
#
# Uso: backend/contrato/comparar.sh
#
# Sai com 0 quando são iguais e com 1 quando há diferença.
set -euo pipefail

raiz="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
base="$(mktemp -d)"
trap 'rm -rf "$base"' EXIT

"$raiz/scripts/go.sh" run ./cmd/api rotas >"$base/rotas.txt"

# O redocly escreve o andamento na saída de erro. Ela só interessa se ele falha.
if ! REDOCLY_TELEMETRY=off npx --yes @redocly/cli@1 bundle "$raiz/docs/api/openapi.yaml" \
  --ext json --output "$base/openapi.json" >"$base/redocly.log" 2>&1; then
  cat "$base/redocly.log" >&2
  exit 1
fi

node "$raiz/backend/contrato/comparar.mjs" "$base/rotas.txt" "$base/openapi.json"
