#!/usr/bin/env bash
# Backup cifrado do banco. Executa dentro do container `backup`.
#
#   backup diario        um backup por dia, em LILICA_BACKUP_HORA (UTC)
#   backup agora         um backup imediato
#   backup retomar       termina o backup que falhou, sem copiar o banco de novo
#   backup listar        nomes no servidor e no destino externo
#   backup ler <nome>    escreve o arquivo cifrado na saída padrão
#   backup totais        total de linhas por tabela
#   backup restaurar     lê o arquivo cifrado da entrada padrão. Veja restaurar.sh
#   backup saude         sai com 0 se houve backup completo nas últimas 26 horas
#   backup age-keygen    gera o par de chaves. Execute fora do servidor
#
# O container só conhece a chave pública. Quem invade o servidor não lê os
# backups antigos, e quem perde a chave privada também não.
#
# Dentro da cifra, o arquivo traz os totais por tabela, a linha DIVISA e o dump.
# Os totais e o dump saem da mesma fotografia do banco.
set -euo pipefail

PASTA=/backups
MARCA="$PASTA/.ultimo-sucesso"
NOME_VALIDO='^lilica-[0-9]{8}T[0-9]{6}Z\.dump\.age$'
DIVISA='--- dump ---'
SQL_TOTAIS="SELECT format('%I.%I', schemaname, tablename) || ' ' ||
  (xpath('/row/n/text()', query_to_xml(
    format('SELECT count(*) AS n FROM %I.%I', schemaname, tablename), false, true, '')))[1]
  FROM pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema') ORDER BY 1;"

log() { printf '%s backup: %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >&2; }
erro() {
  log "ERRO: $*"
  exit 1
}
consultar() { psql --no-psqlrc --quiet --tuples-only --no-align --set ON_ERROR_STOP=1 "$@"; }
totais() { consultar --command "$SQL_TOTAIS"; }

tem_destino() { [ -n "${LILICA_BACKUP_S3_BUCKET:-}" ]; }
remoto() {
  touch /tmp/rclone.conf
  rclone --config /tmp/rclone.conf --retries 3 --low-level-retries 3 --contimeout 15s "$@"
}
destino() { printf 'destino:%s/%s' "$LILICA_BACKUP_S3_BUCKET" "${LILICA_BACKUP_S3_PASTA:-lilica}"; }

# A transação aberta segura a fotografia enquanto o pg_dump lê.
copiar_banco() {
  local fotografia linha
  coproc SESSAO { consultar; }
  local entrada="${SESSAO[1]}" saida="${SESSAO[0]}"
  printf '%s\n' 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;' 'SELECT pg_export_snapshot();' >&"$entrada"
  read -r -t 60 fotografia <&"$saida" || erro 'o banco não respondeu'
  printf '%s\n\\echo %s\n' "$SQL_TOTAIS" "'$DIVISA'" >&"$entrada"
  while true; do
    read -r -t 300 linha <&"$saida" || erro 'não consegui contar as tabelas'
    printf '%s\n' "$linha"
    if [ "$linha" = "$DIVISA" ]; then break; fi
  done
  pg_dump --format=custom --no-owner --no-privileges --snapshot="$fotografia"
}

travar() {
  exec 9>"$PASTA/.trava"
  flock --nonblock 9 || erro 'outro backup está em curso'
}

agora() {
  local nome
  [ -n "${LILICA_BACKUP_CHAVE_PUBLICA:-}" ] || erro 'LILICA_BACKUP_CHAVE_PUBLICA está vazia'
  travar

  nome="lilica-$(date -u +%Y%m%dT%H%M%SZ).dump.age"
  # O nome final só aparece com o arquivo inteiro.
  copiar_banco | age --encrypt --recipient "$LILICA_BACKUP_CHAVE_PUBLICA" >"$PASTA/.parcial" ||
    erro 'a cópia do banco falhou. Os backups antigos continuam aqui'
  mv "$PASTA/.parcial" "$PASTA/$nome"
  log "copiado: $nome ($(stat -c %s "$PASTA/$nome") bytes)"
  concluir
}

# Sem este caminho, um destino fora do ar deixaria uma cópia nova por hora no disco.
retomar() {
  if [ -z "$(find "$PASTA" -maxdepth 1 -name 'lilica-*.dump.age' -mmin -720)" ]; then
    agora
    return
  fi
  travar
  concluir
}

# Envia, aplica a retenção e só então marca o sucesso.
concluir() {
  local dias="${LILICA_BACKUP_DIAS:-30}"
  [[ "$dias" =~ ^[1-9][0-9]*$ ]] || erro 'LILICA_BACKUP_DIAS precisa ser um inteiro maior que zero'

  if tem_destino; then
    # Leva também as cópias que uma falha anterior deixou para trás.
    remoto copy --max-age "${dias}d" --include 'lilica-*.dump.age' "$PASTA" "$(destino)" ||
      erro 'a cópia não chegou ao destino externo'
    remoto delete --min-age "${dias}d" --include 'lilica-*.dump.age' "$(destino)" ||
      log 'AVISO: não consegui apagar as cópias vencidas do destino externo'
  else
    log 'AVISO: sem destino externo. Se o servidor perder o disco, o backup some junto'
  fi
  find "$PASTA" -maxdepth 1 -name 'lilica-*.dump.age' -mmin "+$((dias * 1440))" -delete
  touch "$MARCA"
  log 'concluído'
}

dormir() {
  sleep "$1" &
  wait $!
}

# Processo separado: dentro de `until`, o bash desliga o `set -e` da função.
ate_conseguir() {
  local comando=agora
  until "$0" "$comando"; do
    log 'nova tentativa em 1 hora'
    dormir 3600
    comando=retomar
  done
}

diario() {
  local hora="${LILICA_BACKUP_HORA:-06:00}" alvo passado espera
  [[ "$hora" =~ ^([01][0-9]|2[0-3]):[0-5][0-9]$ ]] || erro 'LILICA_BACKUP_HORA precisa do formato HH:MM'
  alvo=$((10#${hora%:*} * 3600 + 10#${hora#*:} * 60))
  trap 'exit 0' TERM INT

  if [ -z "$(find "$MARCA" -mmin -1440 2>/dev/null)" ]; then
    ate_conseguir
  fi
  while true; do
    passado=$(($(date -u +%s) % 86400))
    espera=$(((alvo - passado + 86400) % 86400))
    dormir "$((espera == 0 ? 86400 : espera))"
    ate_conseguir
  done
}

listar() {
  echo 'No servidor:'
  find "$PASTA" -maxdepth 1 -name 'lilica-*.dump.age' -exec basename {} \; | sort
  if tem_destino; then
    echo 'No destino externo:'
    remoto lsf --include 'lilica-*.dump.age' "$(destino)" | sort
  fi
}

ler() {
  local nome="${1:-}"
  [[ "$nome" =~ $NOME_VALIDO ]] || erro 'informe um nome mostrado por: backup listar'
  if [ -f "$PASTA/$nome" ]; then
    cat "$PASTA/$nome"
  elif tem_destino; then
    remoto cat --error-on-no-transfer "$(destino)/$nome"
  else
    erro "$nome não existe no servidor, e não há destino externo"
  fi
}

# Recebe o conteúdo já decifrado. O `read` consome só as linhas dos totais, e o
# pg_restore segue do ponto em que ele parou.
aplicar() {
  local linha
  : >/tmp/esperado
  while true; do
    IFS= read -r linha || erro 'arquivo inválido, ou chave errada'
    if [ "$linha" = "$DIVISA" ]; then break; fi
    printf '%s\n' "$linha" >>/tmp/esperado
  done
  # Transação única: qualquer falha deixa o banco vazio.
  pg_restore --exit-on-error --single-transaction --no-owner --no-privileges --dbname "$PGDATABASE"
}

restaurar() {
  local objetos
  # A URL inteira vale como nome do banco para o psql e para o pg_restore.
  export PGDATABASE="${LILICA_RESTAURAR_URL:?informe a URL do banco}"
  [ -r /entrada/chave ] || erro 'não consigo ler a chave privada'

  objetos="$(consultar --dbname "$PGDATABASE" --command "SELECT count(*) FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname NOT LIKE 'pg\_%' AND n.nspname <> 'information_schema'")"
  [ "$objetos" = 0 ] || erro 'o banco não está vazio. Nada foi alterado'

  age --decrypt --identity /entrada/chave | aplicar
  consultar --dbname "$PGDATABASE" --command ANALYZE
  consultar --dbname "$PGDATABASE" --command "$SQL_TOTAIS" >/tmp/obtido
  diff /tmp/esperado /tmp/obtido >&2 || erro 'os totais diferem dos gravados no backup'
  log 'restaurado, com os mesmos totais por tabela do momento do backup'
  cat /tmp/obtido
}

case "${1:-}" in
  diario | agora | retomar | listar | totais | restaurar) "$1" ;;
  ler) ler "${2:-}" ;;
  saude) [ -n "$(find "$MARCA" -mmin -1560 2>/dev/null)" ] ;;
  age-keygen) age-keygen ;;
  *) erro "comando desconhecido: ${1:-}" ;;
esac
