#!/usr/bin/env bash
# Prova o RF-17: o backup restaurado num banco vazio traz os mesmos totais.
#
# Usa o serviço `backup` do compose de produção num projeto descartável. O banco
# recebe as migrações do backend, quando existem, mais tabelas de exemplo com
# dados. Um S3 local, sobre uma pasta, faz o papel do destino externo.
set -euo pipefail

raiz="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
id="lilica-teste-backup-$$"
base="$(mktemp -d)"
falhas=0

# As variáveis do ambiente vencem o infra/.env da máquina.
export LILICA_BACKUP_IMAGEM="$id"
LILICA_DB_SENHA="$(openssl rand -hex 16)"
LILICA_BACKUP_S3_ID="$(openssl rand -hex 10)"
LILICA_BACKUP_S3_SEGREDO="$(openssl rand -hex 20)"
export LILICA_DB_SENHA LILICA_BACKUP_S3_ID LILICA_BACKUP_S3_SEGREDO
export LILICA_BACKUP_S3_BUCKET='' LILICA_BACKUP_S3_PASTA=lilica LILICA_BACKUP_S3_REGIAO=local
export LILICA_BACKUP_S3_ENDPOINT="http://$id-s3:9000"
export LILICA_URL_PUBLICA=http://127.0.0.1 LILICA_BACKUP_DIAS=30 LILICA_BACKUP_CHAVE_PUBLICA=pendente

compor() { docker compose --progress quiet -p "$id" -f "$raiz/infra/compose.prod.yml" "$@"; }
backup() { compor run --rm --no-deps -T backup "$@"; }
dentro() { compor run --rm --no-deps -T --entrypoint sh backup -c "$1"; }
sql() { docker exec -i "$1" psql -U lilica -d "$2" -Atq --set ON_ERROR_STOP=1 "${@:3}"; }

# shellcheck disable=SC2329 # chamada pelo trap
limpar() {
  docker rm --force "$id-s3" >/dev/null 2>&1 || true
  compor down --volumes >/dev/null 2>&1 || true
  docker rmi "$id" >/dev/null 2>&1 || true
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
# executar <código esperado> <texto esperado na saída> <nome do caso> <comando...>
executar() {
  local esperado="$1" texto="$2" nome="$3" codigo=0
  shift 3
  "$@" >"$base/saida" 2>&1 || codigo=$?
  if [ "$codigo" = "$esperado" ] && [[ "$(<"$base/saida")" == *"$texto"* ]]; then
    echo "ok      $nome"
  else
    echo "FALHOU  $nome: saiu $codigo, esperado $esperado com o texto: $texto"
    sed 's/^/        /' "$base/saida"
    falhas=$((falhas + 1))
  fi
}

docker build --quiet --tag "$id" "$raiz/infra/backup" >"$base/build" 2>&1 || {
  cat "$base/build"
  exit 1
}
for chave in certa errada; do
  docker run --rm --network none "$id" age-keygen >"$base/$chave" 2>/dev/null
  chmod 600 "$base/$chave"
done
LILICA_BACKUP_CHAVE_PUBLICA="$(sed -n 's/^# public key: //p' "$base/certa")"

compor up --detach --wait db
db="$(compor ps --quiet db)"
shopt -s nullglob
migracoes=("$raiz"/backend/db/migrations/*.sql)
for arquivo in "${migracoes[@]}"; do
  awk '/^-- \+goose Down/ {exit} !/^-- \+goose/' "$arquivo" | sql "$db" lilica >/dev/null
done
echo "        migrações aplicadas: ${#migracoes[@]}"
sql "$db" lilica <<'SQL'
CREATE TABLE exemplo_registros (id uuid PRIMARY KEY, tipo text NOT NULL, fato timestamptz NOT NULL, dados jsonb);
CREATE TABLE exemplo_movimentos (
  id bigserial PRIMARY KEY, registro uuid REFERENCES exemplo_registros, quantidade numeric(12,3) NOT NULL);
CREATE TABLE exemplo_vazia (id int PRIMARY KEY);
CREATE UNIQUE INDEX exemplo_uma_dose ON exemplo_registros (fato) WHERE tipo = 'dose';
INSERT INTO exemplo_registros SELECT gen_random_uuid(), 'diario', now() - n * interval '1 hour',
  jsonb_build_object('texto', 'observação ' || n) FROM generate_series(1, 5000) n;
INSERT INTO exemplo_movimentos (registro, quantidade) SELECT id, -0.5 FROM exemplo_registros LIMIT 1234;
CREATE FUNCTION exemplo_so_insercao() RETURNS trigger LANGUAGE plpgsql AS
  $$ BEGIN RAISE EXCEPTION 'só inserção'; END $$;
CREATE TRIGGER exemplo_imutavel BEFORE UPDATE OR DELETE ON exemplo_registros
  FOR EACH ROW EXECUTE FUNCTION exemplo_so_insercao();
SQL
digital() {
  sql "$db" "$1" -c "SELECT md5(string_agg(r::text, '|' ORDER BY id)) FROM exemplo_registros r
    UNION ALL SELECT md5(string_agg(m::text, '|' ORDER BY id)) FROM exemplo_movimentos m
    UNION ALL SELECT last_value::text FROM exemplo_movimentos_id_seq"
}

velho=lilica-20200101T000000Z.dump.age
envelhecer() { dentro "touch -d '2020-01-01 00:00' /backups/$velho"; }

executar 1 '' 'sem backup, o serviço não está saudável' backup saude
executar 0 'AVISO: sem destino externo' 'sem destino: o serviço avisa no log' backup agora
executar 0 '' 'com backup, o serviço está saudável' backup saude

envelhecer
executar 1 'Os backups antigos continuam aqui' 'dump quebrado: sai com 1' \
  compor run --rm --no-deps -T --env PGDATABASE=nao_existe backup agora
executar 0 "$velho" 'dump quebrado: não apaga cópia antiga' backup listar

export LILICA_BACKUP_S3_BUCKET=copia
executar 1 'não chegou ao destino externo' 'destino fora do ar: sai com 1' backup agora
executar 0 "$velho" 'destino fora do ar: não apaga cópia antiga' dentro 'ls /backups'

copias() { dentro 'ls /backups' | grep -c '^lilica-'; }
antes="$(copias)"
executar 1 'não chegou ao destino externo' 'retomada com o destino fora do ar: sai com 1' backup retomar
conferir 'retomada não acumula cópia no disco' "$antes" "$(copias)"

docker run --detach --name "$id-s3" --network "${id}_saida" --memory 128m --entrypoint sh "$id" -c \
  "mkdir -p /tmp/s3/copia/lilica && touch -d '2020-01-01 00:00' /tmp/s3/copia/lilica/$velho &&
   exec rclone serve s3 --addr :9000 --auth-key '$LILICA_BACKUP_S3_ID,$LILICA_BACKUP_S3_SEGREDO' /tmp/s3" >/dev/null
# O S3 fica pronto em instantes, e a retomada envia o que faltou.
executar 0 concluído 'retomada com o destino de volta: termina o backup' backup retomar
dentro 'rm /backups/.ultimo-sucesso' # a subida faz o primeiro backup sozinha
compor up --detach --wait backup
backup listar >"$base/lista"
nome="$(tail -n 1 "$base/lista")"
conferir 'retencao: a cópia vencida saiu dos dois destinos' 0 "$(grep -c "$velho" "$base/lista" || true)"
conferir 'a cópia de hoje está nos dois destinos' 2 "$(grep -cxF "$nome" "$base/lista")"

backup ler "$nome" >"$base/copia"
conferir 'cifrado: o arquivo é do age' age-encryption.org/v1 "$(head -n 1 "$base/copia" | tr -d '\0')"
conferir 'cifrado: sem texto do banco' 0 "$(grep -caE 'exemplo_|--- dump' "$base/copia" || true)"

export PGPASSWORD="$LILICA_DB_SENHA" LILICA_REDE="${id}_dados"
export LILICA_BACKUP_CHAVE_PRIVADA="$base/certa"
restaurar() { "$raiz/infra/backup/restaurar.sh" "$1" postgres://lilica@db:5432/novo; }
tabelas() { sql "$db" novo -c "SELECT count(*) FROM pg_tables WHERE schemaname = 'public'"; }
sql "$db" lilica -c 'CREATE DATABASE novo'

LILICA_BACKUP_CHAVE_PRIVADA="$base/errada" executar 1 '' 'cifrado: não abre com outra chave' restaurar "$base/copia"
head -c "$(($(stat -c %s "$base/copia") / 2))" "$base/copia" >"$base/cortada"
executar 1 '' 'arquivo cortado é recusado' restaurar "$base/cortada"
conferir 'as duas recusas deixam o banco vazio' 0 "$(tabelas)"

totais="$(backup totais)"
if ! restaurar "$base/copia" >"$base/restaurado" 2>"$base/erros"; then cat "$base/erros"; fi
conferir 'totais iguais: RF-17, os mesmos totais por tabela' "$totais" "$(cat "$base/restaurado")"
conferir 'mesmo conteúdo e mesma sequência' "$(digital lilica)" "$(digital novo)"
executar 1 'só inserção' 'o gatilho de só inserção voltou' sql "$db" novo -c 'DELETE FROM exemplo_registros'
executar 1 'não está vazio' 'banco com dados: a restauração recusa' restaurar "$base/copia"

LILICA_CONFERIR_REDE="${id}_saida" executar 0 'ok      a cópia restaura' 'conferir-backup.sh aprova a cópia externa' \
  "$raiz/scripts/operacao/conferir-backup.sh"
echo "        totais: $(grep exemplo_ "$base/restaurado" | tr '\n' ' ')"

exit "$((falhas > 0))"
