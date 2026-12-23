#!/usr/bin/env bash
# Restaura um backup cifrado num banco vazio e confere os totais por tabela.
#
# Uso: LILICA_BACKUP_CHAVE_PRIVADA=<arquivo> PGPASSWORD=<senha> \
#        infra/backup/restaurar.sh <arquivo> <url do banco>
#
#   <arquivo>        sai de: docker compose ... run --rm -T backup backup ler <nome>
#   <url do banco>   sem a senha: postgres://lilica@db:5432/lilica
#
# Variáveis opcionais:
#   LILICA_REDE            rede do Docker em que o banco responde (padrão lilica_dados)
#   LILICA_BACKUP_IMAGEM   imagem do serviço backup (padrão lilica-backup:local)
#
# Recusa banco que já tem tabela. Falha no meio deixa o banco vazio.
set -euo pipefail

if [ "$#" -ne 2 ]; then
  echo 'uso: infra/backup/restaurar.sh <arquivo> <url do banco>' >&2
  exit 2
fi
chave="${LILICA_BACKUP_CHAVE_PRIVADA:-}"
for arquivo in "$1" "$chave"; do
  if [ ! -f "$arquivo" ]; then
    echo "erro: arquivo não encontrado: ${arquivo:-LILICA_BACKUP_CHAVE_PRIVADA está vazia}" >&2
    exit 2
  fi
done
chave="$(realpath "$chave")"
export LILICA_RESTAURAR_URL="$2"

# O container assume o dono da chave: ela segue com permissão 600.
docker run --rm --interactive --network "${LILICA_REDE:-lilica_dados}" \
  --user "$(stat -c '%u:%g' "$chave")" --memory 256m \
  --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges \
  --env LILICA_RESTAURAR_URL --env PGPASSWORD \
  --volume "$chave:/entrada/chave:ro" \
  "${LILICA_BACKUP_IMAGEM:-lilica-backup:local}" restaurar <"$1"
