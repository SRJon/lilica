#!/usr/bin/env bash
# Executa o `go` num container de versão fixa, com `backend/` como pasta de trabalho.
#
# Uso: scripts/go.sh <args do go>      ex.: scripts/go.sh mod tidy
#
# Variáveis opcionais:
#   LILICA_GO_MEMORIA  limite de memória do container (padrão 1536m)
#   LILICA_GO_REDE     valor de `docker run --network`, usado pelo testar-backend.sh
#   TEST_DATABASE_URL, CGO_ENABLED, GOOS, GOARCH, GOFLAGS  repassadas quando existem
set -euo pipefail

IMAGEM='golang:1.27.3@sha256:e519d3b0a5b285e5aa53ab9eef02bc6bbb9cb04608389b743a136a9ce75f0d1e'

if [ "$#" -eq 0 ]; then
  echo 'uso: scripts/go.sh <args do go>' >&2
  exit 2
fi

raiz="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# O cache é comum às worktrees. A pasta nasce aqui, com o uid do usuário:
# um volume nomeado nasceria do root, e o container sem root não gravaria nele.
cache="${XDG_CACHE_HOME:-$HOME/.cache}/lilica-go"
mkdir -p "$raiz/backend" "$cache/mod" "$cache/build"

opcoes=()
if [ -t 0 ] && [ -t 1 ]; then
  opcoes+=(--tty --interactive)
fi
if [ -n "${LILICA_GO_REDE:-}" ]; then
  opcoes+=(--network "$LILICA_GO_REDE")
fi

exec docker run --rm --init "${opcoes[@]}" \
  --label lilica.papel=go \
  --user "$(id -u):$(id -g)" \
  --cap-drop ALL --security-opt no-new-privileges \
  --memory "${LILICA_GO_MEMORIA:-1536m}" --cpus 2 \
  --volume "$raiz/backend:/src" --workdir /src \
  --volume "$cache/mod:/cache/mod" --volume "$cache/build:/cache/build" \
  --env HOME=/tmp --env GOMODCACHE=/cache/mod --env GOCACHE=/cache/build \
  --env GOTOOLCHAIN=local \
  --env TEST_DATABASE_URL --env CGO_ENABLED --env GOOS --env GOARCH --env GOFLAGS \
  "$IMAGEM" go "$@"
