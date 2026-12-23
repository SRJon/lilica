#!/usr/bin/env bash
# Prova que a cópia externa de hoje existe e restaura. Execute na máquina que
# guarda a chave privada, nunca no servidor.
#
# Uso: scripts/operacao/conferir-backup.sh <arquivo de variáveis>
#
# O arquivo traz LILICA_BACKUP_CHAVE_PRIVADA (caminho) e as LILICA_BACKUP_S3_*,
# com os nomes do infra/.env. Sem argumento, lê do ambiente.
set -euo pipefail

raiz="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
if [ -n "${1:-}" ]; then
  set -a
  # shellcheck source=/dev/null
  . "$1"
  set +a
fi
for nome in LILICA_BACKUP_CHAVE_PRIVADA LILICA_BACKUP_S3_BUCKET LILICA_BACKUP_S3_ENDPOINT \
  LILICA_BACKUP_S3_ID LILICA_BACKUP_S3_SEGREDO; do
  if [ -z "${!nome:-}" ]; then
    echo "erro: falta $nome" >&2
    exit 2
  fi
done

export LILICA_BACKUP_S3_BUCKET LILICA_BACKUP_S3_PASTA="${LILICA_BACKUP_S3_PASTA:-lilica}"
export RCLONE_CONFIG_DESTINO_TYPE=s3 RCLONE_CONFIG_DESTINO_PROVIDER=Other
export RCLONE_CONFIG_DESTINO_ENDPOINT="$LILICA_BACKUP_S3_ENDPOINT"
export RCLONE_CONFIG_DESTINO_REGION="${LILICA_BACKUP_S3_REGIAO:-}"
export RCLONE_CONFIG_DESTINO_ACCESS_KEY_ID="$LILICA_BACKUP_S3_ID"
export RCLONE_CONFIG_DESTINO_SECRET_ACCESS_KEY="$LILICA_BACKUP_S3_SEGREDO"

id="lilica-conferir-$$"
base="$(mktemp -d)"
limpar() {
  docker rm --force --volumes "$id" >/dev/null 2>&1 || true
  docker network rm "$id" >/dev/null 2>&1 || true
  rm -rf "$base"
}
trap limpar EXIT

if [ -z "${LILICA_BACKUP_IMAGEM:-}" ]; then
  export LILICA_BACKUP_IMAGEM=lilica-backup:local
  docker build --quiet --tag "$LILICA_BACKUP_IMAGEM" "$raiz/infra/backup" >/dev/null 2>&1
fi
externo() {
  docker run --rm --network "${LILICA_CONFERIR_REDE:-bridge}" --memory 192m \
    --env LILICA_BACKUP_S3_BUCKET --env LILICA_BACKUP_S3_PASTA \
    --env RCLONE_CONFIG_DESTINO_TYPE --env RCLONE_CONFIG_DESTINO_PROVIDER \
    --env RCLONE_CONFIG_DESTINO_ENDPOINT --env RCLONE_CONFIG_DESTINO_REGION \
    --env RCLONE_CONFIG_DESTINO_ACCESS_KEY_ID --env RCLONE_CONFIG_DESTINO_SECRET_ACCESS_KEY \
    "$LILICA_BACKUP_IMAGEM" "$@"
}

# Container novo não tem arquivo local, então a lista é só a do destino externo.
externo listar >"$base/lista"
ultimo="$(grep -E '^lilica-[0-9]{8}T[0-9]{6}Z\.dump\.age$' "$base/lista" | tail -n 1 || true)"
if [ -z "$ultimo" ]; then
  echo 'FALHOU  o destino externo está vazio' >&2
  exit 1
fi
marca="${ultimo#lilica-}"
marca="${marca%%.*}"
quando="$(date -u -d "${marca:0:4}-${marca:4:2}-${marca:6:2} ${marca:9:2}:${marca:11:2}:${marca:13:2}" +%s)"
if [ "$(($(date -u +%s) - quando))" -gt $((26 * 3600)) ]; then
  echo "FALHOU  a última cópia externa tem mais de 26 horas: $ultimo" >&2
  exit 1
fi
echo "ok      cópia externa recente: $ultimo"

externo ler "$ultimo" >"$base/copia"
PGPASSWORD="$(openssl rand -hex 16)"
export PGPASSWORD
docker network create --internal "$id" >/dev/null
docker run --detach --name "$id" --network "$id" --memory 256m \
  --env POSTGRES_USER=lilica --env POSTGRES_PASSWORD="$PGPASSWORD" \
  --entrypoint docker-entrypoint.sh --user root "$LILICA_BACKUP_IMAGEM" postgres >/dev/null
for _ in $(seq 1 60); do
  docker exec "$id" pg_isready -q -h 127.0.0.1 -U lilica && break
  sleep 0.5
done
LILICA_REDE="$id" "$raiz/infra/backup/restaurar.sh" "$base/copia" "postgres://lilica@$id:5432/lilica"
echo 'ok      a cópia restaura com os mesmos totais por tabela'
