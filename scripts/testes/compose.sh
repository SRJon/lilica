#!/usr/bin/env bash
# Prova o RF-15: um comando do Compose sobe web, API e banco num volume vazio, e
# as migrações executam sozinhas. Usa projeto, porta, volumes e senha
# descartáveis, e apaga tudo no fim.
set -euo pipefail

raiz="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
id="lilica-teste-compose-$$"
base="$(mktemp -d)"
falhas=0

# As variáveis do ambiente vencem o infra/.env da máquina.
export LILICA_API_IMAGEM="$id-api" LILICA_WEB_IMAGEM="$id-web" LILICA_BACKUP_IMAGEM="$id-backup"
export LILICA_WEB_PORTA=0 LILICA_URL_PUBLICA=http://127.0.0.1 LILICA_COOKIE_SEGURO=false
export LILICA_FCM_CREDENCIAL='' LILICA_BACKUP_S3_BUCKET='' LILICA_BACKUP_CHAVE_PUBLICA=pendente
LILICA_DB_SENHA="$(openssl rand -hex 16)"
export LILICA_DB_SENHA

compor() { docker compose --progress quiet -p "$id" -f "$raiz/infra/compose.prod.yml" "$@"; }
# shellcheck disable=SC2329 # chamada pelo trap
limpar() {
  docker rm --force "$id-lenta" "$id-prazos" >/dev/null 2>&1 || true
  docker network rm "$id-prazos" >/dev/null 2>&1 || true
  compor down --volumes >/dev/null 2>&1 || true
  docker rmi "$id-api" "$id-web" "$id-backup" >/dev/null 2>&1 || true
  rm -rf "$base"
}
trap limpar EXIT

conferir() {
  if [ "$2" = "$3" ]; then
    echo "ok      $1"
  else
    printf 'FALHOU  %s\n--- esperado\n%s\n--- obtido\n%s\n' "$1" "$2" "$3"
    falhas=$((falhas + 1))
  fi
}

for peca in api:backend web:app backup:infra/backup; do
  if ! docker build --tag "$id-${peca%%:*}" "$raiz/${peca#*:}" >"$base/build" 2>&1; then
    tail -n 30 "$base/build"
    echo "FALHOU  a imagem ${peca%%:*} não constrói"
    exit 1
  fi
done
LILICA_BACKUP_CHAVE_PUBLICA="$(docker run --rm --network none "$id-backup" age-keygen 2>/dev/null |
  sed -n 's/^# public key: //p')"

if ! compor up --detach --no-build --wait --wait-timeout 180; then
  compor ps --all
  compor logs --tail 30
  echo 'FALHOU  sobe vazio'
  exit 1
fi
saudaveis() { compor ps --format '{{.Service}} {{.Health}}' | sort | tr '\n' ' '; }
conferir 'sobe vazio: RF-15, todos os serviços saudáveis' \
  'api healthy backup healthy db healthy web healthy ' "$(saudaveis)"

url="http://$(compor port web 8080)"
codigo() { curl --silent --max-time 15 --output "$base/corpo" --write-out '%{http_code}' "$1" || true; }
conferir 'migracoes: RF-15, a saúde responde 200 pela web' 200 "$(codigo "$url/api/saude")"

# O esquema inteiro e o total de linhas por tabela, com as versões das migrações.
retrato() {
  compor exec -T db pg_dump -U lilica --schema-only --restrict-key=teste lilica
  compor exec -T backup backup totais
}
retrato >"$base/antes"
conferir 'migracoes: o banco tem tabelas' sim "$(grep -q 'CREATE TABLE' "$base/antes" && echo sim || echo não)"
compor restart api
compor up --detach --no-build --wait --wait-timeout 120
retrato >"$base/depois"
conferir 'segunda subida: reiniciar a API não altera o banco' '' "$(diff "$base/antes" "$base/depois" || true)"

codigo "$url/" >/dev/null
cp "$base/corpo" "$base/index"
conferir 'rota da web: /remedios responde 200' 200 "$(codigo "$url/remedios")"
conferir 'rota da web: /remedios é o index.html' '' "$(diff "$base/index" "$base/corpo" || true)"

compor ps --quiet | xargs docker inspect --format \
  '{{index .Config.Labels "com.docker.compose.service"}}{{range .NetworkSettings.Ports}}{{range .}} {{.HostIp}}{{end}}{{end}}' |
  sort >"$base/portas"
conferir 'portas: só a web publica, e só em 127.0.0.1' $'api\nbackup\ndb\nweb 127.0.0.1' "$(<"$base/portas")"

marca="busca$(openssl rand -hex 6)"
codigo "$url/api/remedios?busca=$marca" >/dev/null
codigo "$url/convite/$marca?x=$marca" >/dev/null
sleep 1
compor logs >"$base/log" 2>&1
conferir 'log: o pedido aparece' sim "$(grep -q '/api/remedios' "$base/log" && echo sim || echo não)"
conferir 'log: a busca e o convite não aparecem' 0 "$(grep -c "$marca" "$base/log" || true)"

# Um telefone repetido, num índice único de verdade, em tabela temporária.
telefone="+5500$(shuf -i 100000000-999999999 -n 1)"
compor exec -T db psql -U lilica -d lilica >"$base/repetido" 2>&1 <<SQL || true
create temp table contato (telefone text unique);
prepare gravar(text) as insert into contato values (\$1);
\\set VERBOSITY terse
execute gravar('$telefone');
execute gravar('$telefone');
SQL
sleep 1
compor logs db >"$base/log" 2>&1
conferir 'log do banco: o erro aparece' sim \
  "$(grep -q 'duplicate key value violates unique constraint' "$base/log" && echo sim || echo não)"
conferir 'log do banco: sem a linha do valor' 0 "$(grep -c 'Key (telefone)' "$base/log" || true)"

# A API falsa responde em 3 s. O Nginx da web desiste em 1 s na rota comum e em 9 s
# nas duas longas: os mesmos blocos da produção, com o tempo reduzido.
sed -e 's/proxy_read_timeout 30s;/proxy_read_timeout 1s;/' \
  -e 's/proxy_read_timeout 610s;/proxy_read_timeout 9s;/' "$raiz/app/nginx.conf" >"$base/nginx.conf"
chmod 755 "$base" && chmod 644 "$base/nginx.conf"
conferir 'prazos: o nginx.conf tem os dois' 2 "$(grep -cE 'proxy_read_timeout (1|9)s;' "$base/nginx.conf")"
# O Nginx do servidor fica na frente, e cortaria antes sem o mesmo bloco.
longas() { grep -A3 -F 'location ~ ^/api/pacientes/[^/]+/(exportacao|apagar)$ {' "$1" | grep -c 'proxy_read_timeout 6[12]0s;'; }
conferir 'prazos: o Nginx do servidor tem o mesmo bloco' '1 1' \
  "$(longas "$raiz/app/nginx.conf" || true) $(longas "$raiz/infra/servidor/lilica.conf.exemplo" || true)"
docker network create "$id-prazos" >/dev/null
docker run --detach --name "$id-lenta" --network "$id-prazos" --network-alias api \
  --entrypoint nc "$id-backup" -lk -p 8080 -e sh -c \
  'read -r _; sleep 3; printf "HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok"' >/dev/null
docker run --detach --name "$id-prazos" --network "$id-prazos" --publish 127.0.0.1::8080 \
  --volume "$base/nginx.conf:/etc/nginx/conf.d/default.conf:ro" "$id-web" >/dev/null
lenta="http://$(docker port "$id-prazos" 8080)"
for _ in $(seq 20); do
  if [ "$(codigo "$lenta/saude-web")" = 200 ]; then break; fi
  sleep 0.5
done
conferir 'prazos: a rota comum desiste' 504 "$(codigo "$lenta/api/pacientes/p1/remedios")"
conferir 'prazos: a exportação espera' 200 "$(codigo "$lenta/api/pacientes/p1/exportacao")"
conferir 'prazos: apagar espera' 200 "$(codigo "$lenta/api/pacientes/p1/apagar")"

api="$(compor ps --quiet api)"
conferir 'parada: o Docker espera mais que a API' 20 "$(docker inspect --format '{{.Config.StopTimeout}}' "$api")"
compor stop api >/dev/null 2>&1
conferir 'parada: a API sai sozinha, com código 0' 0 "$(docker inspect --format '{{.State.ExitCode}}' "$api")"

exit "$((falhas > 0))"
