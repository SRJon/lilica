#!/usr/bin/env bash
# Prova o manual e o RF-17 com dados gravados pela API: cria a conta com os comandos
# de docs/operacao/instalacao.md, registra, faz o backup, restaura num banco vazio e
# religa a API sobre o banco restaurado. Usa um projeto descartável.
set -euo pipefail

raiz="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
id="lilica-teste-restauracao-$$"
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
sql() { compor exec -T db psql -U lilica -d "$1" -Atq --set ON_ERROR_STOP=1; }

for peca in api:backend web:app backup:infra/backup; do
  if ! docker build --tag "$id-${peca%%:*}" "$raiz/${peca#*:}" >"$base/build" 2>&1; then
    tail -n 30 "$base/build"
    exit 1
  fi
done
docker run --rm --network none "$id-backup" age-keygen >"$base/chave" 2>/dev/null
chmod 600 "$base/chave"
LILICA_BACKUP_CHAVE_PUBLICA="$(sed -n 's/^# public key: //p' "$base/chave")"
compor up --detach --no-build --wait --wait-timeout 180

# O bloco do manual que traz o comando, com os exemplos preenchidos.
telefone=11900000001
manual() {
  local bloco
  bloco="$(awk -v comando="$1" '/^```bash/ {b = ""; d = 1; next} /^```/ {if (d && index(b, comando)) print b; d = 0}
    d {b = b $0 "\n"}' "$raiz/docs/operacao/instalacao.md" |
    sed -e '/^cd /d' -e 's/docker compose -f compose.prod.yml/compor/' -e "s/<telefone>/$telefone/" \
      -e 's/<nome>/Marina Valdoreste/' -e 's/<nome da pessoa cuidada>/Dona Lúcia/')"
  [ -n "$bloco" ] || { echo "sem bloco no manual: $1" && return 1; }
  eval "$bloco"
}
url="http://$(compor port web 8080)"
# pedir <método> <rota> [corpo]: o corpo da resposta fica em $base/corpo.
pedir() {
  curl --silent --max-time 30 --output "$base/corpo" --write-out '%{http_code}' --request "$1" \
    --cookie "$base/cookies" --cookie-jar "$base/cookies" --header 'Origin: http://127.0.0.1' \
    --header 'Content-Type: application/json' ${3:+--data "$3"} "$url$2" || true
}
entrar() { pedir POST /api/sessoes "$(jq -n --arg t "$telefone" --arg s "$1" '{telefone: $t, senha: $s}')"; }

# O espaço nas pontas faz parte da senha.
primeira='  primeira senha  ' segunda=' segunda senha '
conferir 'manual: criar-responsavel' feito "$(manual criar-responsavel <<<"$primeira" 2>&1)"
conferir 'manual: a conta entra' 201 "$(entrar "$primeira")"
conferir 'manual: redefinir-senha' feito "$(manual redefinir-senha <<<"$segunda" 2>&1)"
conferir 'manual: a sessão antiga caiu' 401 "$(pedir GET /api/eu)"
conferir 'manual: a senha antiga não entra' 401 "$(entrar "$primeira")"
conferir 'manual: a senha nova entra' 201 "$(entrar "$segunda")"

novo() { cat /proc/sys/kernel/random/uuid; }
agora() { date -u +%Y-%m-%dT%H:%M:%SZ; }
gravar() {
  local codigo
  codigo="$(pedir "$1" "$2" "$3")"
  [[ "$codigo" = 20? ]] || { conferir "gravar $2" 20x "$codigo $(<"$base/corpo")" && return 0; }
}
gravar POST /api/eu/termo ''
pedir GET /api/eu >/dev/null
p="/api/pacientes/$(jq -r '.pacientes[0].id' "$base/corpo")"
remedio="$(novo)" prescricao="$(novo)" dose="$(novo)"
gravar POST "$p/remedios" "{\"id\":\"$remedio\",\"nome\":\"Remédio de teste\",\"unidade\":\"gota\",\"via\":\"oral\",\"rendimento\":\"400\",\"exige_receita\":false}"
gravar POST "$p/remedios/$remedio/entradas" "{\"id\":\"$(novo)\",\"embalagens\":2,\"ocorrido_em\":\"$(agora)\"}"
gravar POST "$p/remedios/$remedio/prescricoes" "{\"id\":\"$prescricao\",\"tipo\":\"se_necessario\",\"quantidade\":\"20\",\"intervalo_minimo_min\":1,\"maximo_dia\":50}"
gravar POST "$p/doses" "{\"id\":\"$dose\",\"prescricao_id\":\"$prescricao\",\"ocorrido_em\":\"$(agora)\",\"resultado\":\"dada\",\"origem\":\"na_hora\",\"confirmacoes\":[]}"
gravar POST "$p/registros/$dose/anular" '{"motivo":"Digitei errado"}'
gravar POST "$p/prescricoes/$prescricao/alterar" "{\"id\":\"$(novo)\",\"motivo\":\"Troca de teste\",\"comecar_agora\":true,\"tipo\":\"se_necessario\",\"quantidade\":\"10\",\"intervalo_minimo_min\":1,\"maximo_dia\":50}"
for n in $(seq 40); do
  gravar POST "$p/registros" "{\"id\":\"$(novo)\",\"tipo\":\"diario\",\"ocorrido_em\":\"$(agora)\",\"dados\":{\"como_passou\":\"bem\"},\"texto\":\"observação $n\"}"
done
conferir 'exportar antes do backup' 200 "$(pedir GET "$p/exportacao")"
# A API religada pode criar o aviso do resumo do dia, então a fila de avisos fica fora.
dados() { jq --sort-keys 'del(.gerado_em, .tabelas.notificacoes)' "$base/corpo"; }
dados >"$base/exportado"
conferir 'a exportação traz os 41 registros' 41 "$(jq '.tabelas.registros | length' "$base/exportado")"

# Com a API parada, nada muda entre o backup e a comparação.
compor stop api >/dev/null 2>&1
backup() { compor exec -T backup backup "$@"; }
if ! backup agora 2>"$base/erros"; then
  cat "$base/erros"
  exit 1
fi
backup ler "$(backup listar | tail -n 1)" >"$base/copia"
totais="$(backup totais)"
sql lilica <<<'CREATE DATABASE novo'
PGPASSWORD="$LILICA_DB_SENHA" LILICA_REDE="${id}_dados" LILICA_BACKUP_CHAVE_PRIVADA="$base/chave" \
  "$raiz/infra/backup/restaurar.sh" "$base/copia" postgres://lilica@db:5432/novo >"$base/restaurado" 2>"$base/erros" ||
  cat "$base/erros"
conferir 'RF-17: os mesmos totais por tabela' "$totais" "$(<"$base/restaurado")"

digital() {
  sql "$1" <<'SQL'
SELECT format('SELECT %L, md5(coalesce(string_agg(t::text, E''\n'' ORDER BY t::text), '''')) FROM %I t', tablename, tablename)
FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename \gexec
SQL
}
original="$(digital lilica)"
restaurado="$(digital novo)"
conferir 'RF-17: a comparação cobre todas as tabelas' "$(wc -l <<<"$totais")" "$(wc -l <<<"$original")"
conferir 'RF-17: o mesmo conteúdo em cada tabela' "$original" "$restaurado"

# Os gatilhos são por linha: tabela vazia aceitaria tudo, sem provar nada.
for tabela in registros alteracoes movimentos_estoque; do
  coluna=id
  if [ "$tabela" = registros ]; then coluna=texto; fi
  conferir "só inserção: $tabela tem linhas" t "$(sql novo <<<"SELECT count(*) > 0 FROM $tabela")"
  # A mensagem traz o nome da tabela: o CASCADE também dispara o gatilho das outras.
  recusa="em $tabela não é permitido|o conteúdo do registro não aceita alteração"
  for comando in "UPDATE $tabela SET $coluna = $([ "$coluna" = id ] && echo id || echo "texto || 'x'")" \
    "DELETE FROM $tabela" "TRUNCATE $tabela CASCADE"; do
    erro="$(sql novo <<<"$comando" 2>&1)" && erro="aceito: $erro"
    [[ "$erro" =~ $recusa ]] && erro=recusado
    conferir "só inserção: ${comando%% SET*} é recusado" recusado "$erro"
  done
done

sql postgres <<<'ALTER DATABASE lilica RENAME TO antigo; ALTER DATABASE novo RENAME TO lilica;'
compor up --detach --no-build --wait --wait-timeout 120 api
conferir 'banco restaurado: a sessão continua valendo' 200 "$(pedir GET /api/eu)"
conferir 'banco restaurado: exportar' 200 "$(pedir GET "$p/exportacao")"
conferir 'banco restaurado: a API devolve os mesmos dados' '' \
  "$(dados | diff "$base/exportado" - | head -n 20 || true)"
echo "        totais: $(grep -v ' 0$' <<<"$totais" | tr '\n' ' ')"

exit "$((falhas > 0))"
