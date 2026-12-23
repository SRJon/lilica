#!/usr/bin/env bash
# Prova que o verificar-segredos.sh acusa um segredo plantado e aceita o que está
# certo. Usa repositórios temporários, e o segredo falso é sorteado na hora.
set -euo pipefail

aqui="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
base="$(mktemp -d)"
trap 'rm -rf "$base"' EXIT
falhas=0

segredo() {
  printf 'token = "ghp_%s"\n' "$(head -c 400 /dev/urandom | base64 -w0 | tr -dc 'A-Za-z0-9' | cut -c1-36)"
}
commitar() {
  git -C "$1" add --all
  git -C "$1" -c user.name=teste -c user.email=teste@example.test commit --quiet --message "$2"
}
novo() {
  git init --quiet "$base/$1"
  echo '.env' >"$base/$1/.gitignore"
  commitar "$base/$1" inicio
}
esperar() {
  local nome="$1" esperado="$2" repo="$3" codigo=0
  "$aqui/verificar-segredos.sh" "$repo" >"$base/saida" 2>&1 || codigo=$?
  if [ "$codigo" -ne "$esperado" ]; then
    echo "FALHOU  $nome: saiu $codigo, esperado $esperado"
    cat "$base/saida"
    falhas=$((falhas + 1))
  elif grep -qE 'ghp_[A-Za-z0-9]{36}' "$base/saida"; then
    echo "FALHOU  $nome: a saída mostra o segredo"
    falhas=$((falhas + 1))
  else
    echo "ok      $nome (saiu $codigo)"
  fi
}

novo limpo
segredo >"$base/limpo/.env"
esperar 'repositório limpo, com segredo só no .env ignorado' 0 "$base/limpo"

novo historico
segredo >"$base/historico/config.txt"
commitar "$base/historico" planta
rm "$base/historico/config.txt"
commitar "$base/historico" remove
esperar 'segredo commitado e depois removido' 1 "$base/historico"
git -C "$base/historico" worktree add --quiet -b outra "$base/worktree" HEAD
esperar 'o mesmo histórico, visto de uma worktree' 1 "$base/worktree"

novo arvore
mkdir "$base/arvore/pasta com espaço"
segredo >"$base/arvore/pasta com espaço/novo.txt"
esperar 'segredo em arquivo ainda não adicionado' 1 "$base/arvore"

git clone --quiet --depth 1 "file://$base/historico" "$base/raso"
esperar 'clone raso é recusado' 2 "$base/raso"

exit "$((falhas > 0))"
