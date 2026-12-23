#!/usr/bin/env bash
# Sobe um PostgreSQL de teste e executa `go vet` e `go test` contra ele.
#
# Uso: scripts/testar-backend.sh [pacotes] [-- flags do go test]
#   scripts/testar-backend.sh
#   scripts/testar-backend.sh ./internal/estoque -- -run TestSaldo -v
#
# Sai com o código do `go vet` ou do `go test`, ou com:
#   69  o banco de teste não respondeu
#   75  outra worktree segurou a trava além de LILICA_TESTE_ESPERA (padrão 900 s)
set -euo pipefail

IMAGEM='postgres:17.11-alpine@sha256:3540c0362c809df084ffac0ae69fe794515f9de92692f02178bcdce0ef0302ac'
CONTAINER='lilica-teste-pg'
ROTULO='lilica.papel=teste-pg'

raiz="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

pacotes=()
while [ "$#" -gt 0 ]; do
  if [ "$1" = '--' ]; then
    shift
    break
  fi
  pacotes+=("$1")
  shift
done
if [ "${#pacotes[@]}" -eq 0 ]; then
  pacotes=(./...)
fi

if [ ! -f "$raiz/backend/go.mod" ]; then
  echo 'erro: backend/go.mod não existe. Crie com: scripts/go.sh mod init <módulo>' >&2
  exit 2
fi

# A pasta comum do git é a mesma nas três worktrees, então a trava também é.
trava="$(git -C "$raiz" rev-parse --path-format=absolute --git-common-dir)/lilica-teste.lock"
exec 9>"$trava"
if ! flock --nonblock 9; then
  echo 'aguardando a trava de teste de outra worktree...' >&2
  if ! flock --timeout "${LILICA_TESTE_ESPERA:-900}" 9; then
    echo 'erro: a trava de teste não foi liberada a tempo' >&2
    exit 75
  fi
fi

# O filtro pelo rótulo garante que só sai container criado por este script.
remover_banco() {
  local ids
  ids="$(docker ps --all --quiet --filter "name=^/${CONTAINER}\$" --filter "label=$ROTULO")"
  if [ -n "$ids" ]; then
    docker rm --force --volumes "$ids" >/dev/null
  fi
}
filho=''
interromper() {
  if [ -n "$filho" ]; then
    kill -TERM "$filho" 2>/dev/null || true
    wait "$filho" || true
  fi
  exit "$1"
}
# O bash só atende o trap entre comandos. Em segundo plano, com `wait`, a
# interrupção vale na hora e não deixa o container do go vivo com a trava.
executar_go() {
  "$raiz/scripts/go.sh" "$@" &
  filho=$!
  wait "$filho"
  filho=''
}
trap remover_banco EXIT
trap 'interromper 130' INT
trap 'interromper 143' TERM
remover_banco # sobra de execução morta com SIGKILL

banco="$(basename "$raiz" | tr '[:upper:]' '[:lower:]' | tr -c 'a-z0-9\n' '_')_teste"

# Sem porta publicada: o container do go entra na rede deste. O banco escuta só
# no loopback dessa rede, por isso `trust` não expõe nada e não há senha aqui.
docker run --detach --name "$CONTAINER" --label "$ROTULO" \
  --memory 256m --cpus 1 \
  --env POSTGRES_USER=lilica --env "POSTGRES_DB=$banco" \
  --env POSTGRES_HOST_AUTH_METHOD=trust \
  "$IMAGEM" -c listen_addresses=127.0.0.1 \
  -c fsync=off -c synchronous_commit=off -c full_page_writes=off >/dev/null

# Durante o initdb o servidor temporário não abre TCP. Por isso -h 127.0.0.1.
pronto=''
for _ in $(seq 1 60); do
  if docker exec "$CONTAINER" pg_isready -q -h 127.0.0.1 -U lilica -d "$banco" 2>/dev/null; then
    pronto=1
    break
  fi
  sleep 0.5
done
if [ -z "$pronto" ]; then
  echo 'erro: o banco de teste não respondeu em 30 s' >&2
  docker logs --tail 30 "$CONTAINER" >&2 || true
  exit 69
fi

export TEST_DATABASE_URL="postgres://lilica@127.0.0.1:5432/${banco}?sslmode=disable"
export LILICA_GO_REDE="container:$CONTAINER"

executar_go vet "${pacotes[@]}"
# -p 1: os pacotes dividem o mesmo banco, e em paralelo um apagaria o dado do outro.
# -count=1: o cache do go não enxerga o banco e repetiria um verde antigo.
executar_go test -p 1 -count=1 "$@" "${pacotes[@]}"
