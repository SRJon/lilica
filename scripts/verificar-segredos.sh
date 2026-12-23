#!/usr/bin/env bash
# Procura segredo no histórico do git e na árvore de trabalho, com o gitleaks.
#
# Uso: scripts/verificar-segredos.sh [repositório]    (padrão: este repositório)
#
# O histórico cobre todas as branches. A árvore cobre o que o git rastreia e o
# que ainda não foi adicionado. Arquivo ignorado, como o .env, fica de fora.
#
# Sai com 0 sem achado, 1 com achado, e 2 quando a verificação não pôde ocorrer.
set -euo pipefail

IMAGEM='zricethezav/gitleaks:v8.30.1@sha256:c00b6bd0aeb3071cbcb79009cb16a60dd9e0a7c60e2be9ab65d25e6bc8abbb7f'
CODIGO_ACHADO=42 # distingue achado de falha do docker ou do próprio gitleaks

alvo="${1:-$(dirname "${BASH_SOURCE[0]}")/..}"
if ! raiz="$(git -C "$alvo" rev-parse --show-toplevel)"; then
  exit 2
fi
if [ "$(git -C "$raiz" rev-parse --is-shallow-repository)" = 'true' ]; then
  echo 'erro: clone raso não tem o histórico inteiro. No CI, use fetch-depth: 0' >&2
  exit 2
fi
if ! git -C "$raiz" rev-parse --quiet --verify HEAD >/dev/null; then
  echo 'erro: o repositório não tem commit' >&2
  exit 2
fi
# Numa worktree, o .git é um arquivo que aponta para esta pasta.
comum="$(git -C "$raiz" rev-parse --path-format=absolute --git-common-dir)"

temporaria="$(mktemp -d)"
trap 'rm -rf "$temporaria"' EXIT
mkdir "$temporaria/arvore"
# Arquivo rastreado e apagado do disco não existe para copiar: o histórico o cobre.
(
  cd "$raiz"
  git ls-files -z --cached --others --exclude-standard |
    while IFS= read -r -d '' arquivo; do
      if [ -f "$arquivo" ] || [ -L "$arquivo" ]; then
        printf '%s\0' "$arquivo"
      fi
    done |
    tar --create --null --no-recursion --verbatim-files-from --files-from=-
) | tar --extract --directory "$temporaria/arvore"

# --redact: o log do CI é público, e o achado não pode vazar por ele.
gitleaks() {
  local comando="$1" caminho="$2"
  docker run --rm --network none --memory 512m --cpus 2 \
    --user "$(id -u):$(id -g)" --cap-drop ALL --security-opt no-new-privileges \
    --volume "$raiz:$raiz:ro" --volume "$comum:$comum:ro" \
    --volume "$temporaria/arvore:/arvore:ro" --workdir "$caminho" \
    "$IMAGEM" "$comando" --no-banner --redact --verbose \
    --exit-code "$CODIGO_ACHADO" "$caminho"
}

achado=''
verificar() {
  local nome="$1" codigo=0
  shift
  echo "== $nome"
  gitleaks "$@" || codigo=$?
  if [ "$codigo" -eq "$CODIGO_ACHADO" ]; then
    achado=1
  elif [ "$codigo" -ne 0 ]; then
    echo "erro: o gitleaks falhou com código $codigo" >&2
    exit 2
  fi
}

verificar 'histórico' git "$raiz"
verificar 'árvore' dir /arvore

if [ -n "$achado" ]; then
  echo 'SEGREDO ENCONTRADO. Revogue a credencial antes de limpar o histórico.' >&2
  exit 1
fi
echo 'nenhum segredo encontrado'
