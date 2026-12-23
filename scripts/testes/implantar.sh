#!/usr/bin/env bash
# Prova a troca e a volta das imagens com um `docker` falso, sem servidor.
# FALSO_BANCO, FALSO_BACKUP, FALSO_PULL e FALSO_UP escolhem o que ele responde.
set -euo pipefail

raiz="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
base="$(mktemp -d)"
trap 'rm -rf "$base"' EXIT
falhas=0

mkdir "$base/bin" "$base/servidor"
cat >"$base/bin/docker" <<'FALSO'
#!/usr/bin/env bash
echo "$*" >>"$REGISTRO"
case "$*" in
  'image inspect'*) exit 1 ;;
  pull*) exit "${FALSO_PULL:-0}" ;;
  'volume ls'*) echo "${FALSO_BANCO-lilica_pgdata}" ;;
  *'backup agora') exit "${FALSO_BACKUP:-0}" ;;
  *' up '*) exit "${FALSO_UP:-0}" ;;
esac
FALSO
chmod +x "$base/bin/docker"
export REGISTRO="$base/registro" PATH="$base/bin:$PATH"
cp "$raiz/infra/servidor/implantar.sh" "$base/servidor/"
cd "$base/servidor"

trio() { for p in api web backup; do printf 'ghcr.io/srjon/lilica-%s@sha256:%064d\n' "$p" "$1"; done; }
versao() { sed -n 's/^LILICA_\(API\|WEB\|BACKUP\)_IMAGEM=.*\(.\)$/\2/p' .env | tr -d '\n'; }
# conferir <nome> <código> <versão em uso depois> <argumentos do implantar.sh...>
conferir() {
  local nome="$1" codigo="$2" depois="$3" obtido=0
  shift 3
  : >"$REGISTRO"
  ./implantar.sh "$@" >"$base/saida" 2>&1 || obtido=$?
  if [ "$obtido/$(versao)" = "$codigo/$depois" ]; then
    echo "ok      $nome"
  else
    echo "FALHOU  $nome: esperado $codigo/$depois, obtido $obtido/$(versao)"
    sed 's/^/        /' "$base/saida"
    falhas=$((falhas + 1))
  fi
}
v() { mapfile -t V < <(trio "$1"); }

printf 'LILICA_API_IMAGEM=\nLILICA_WEB_IMAGEM=\nLILICA_BACKUP_IMAGEM=\nLILICA_DB_SENHA=segredo' >.env

conferir 'imagem sem digest é recusada' 2 '' a b c
conferir 'volta sem versão anterior é recusada' 2 '' --voltar
v 1; FALSO_BANCO='' FALSO_BACKUP=1 conferir 'primeira subida, sem banco, dispensa o backup' 0 111 "${V[@]}"
v 2; FALSO_PULL=1 conferir 'falha ao baixar não altera nada' 1 111 "${V[@]}"
FALSO_BACKUP=1 conferir 'sem backup a troca não ocorre' 1 111 "${V[@]}"
if grep -q ' up ' "$REGISTRO"; then echo 'FALHOU  subiu sem backup' && falhas=$((falhas + 1)); fi
conferir 'troca com backup' 0 222 "${V[@]}"
v 3; FALSO_UP=1 conferir 'serviço doente sai com 1' 1 333 "${V[@]}"
v 4; FALSO_UP=1 conferir 'segunda troca ruim seguida' 1 444 "${V[@]}"
FALSO_BACKUP=1 conferir 'volta: alcança a última boa, mesmo sem backup' 0 222 --voltar
conferir 'volta: da boa vai para a anterior' 0 111 --voltar
v 5; FALSO_BACKUP=1 LILICA_SEM_BACKUP=1 conferir 'LILICA_SEM_BACKUP dispensa o backup' 0 555 "${V[@]}"

if ! grep -qx 'LILICA_DB_SENHA=segredo' .env || [ "$(stat -c %a .env)" != 600 ]; then
  echo 'FALHOU  o resto do .env ou a permissão dele mudou'
  falhas=$((falhas + 1))
fi
exit "$((falhas > 0))"
