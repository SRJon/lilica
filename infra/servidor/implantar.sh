#!/usr/bin/env bash
# Troca as imagens em uso no servidor. O workflow `deploy` chama este script, que
# fica ao lado do compose.prod.yml e do .env.
#
# Uso: ./implantar.sh <imagem da api> <imagem da web> <imagem do backup>
#      ./implantar.sh --voltar       volta às últimas imagens que funcionaram
#
# Faz um backup antes da troca, porque a API migra o banco quando sobe. Sem esse
# backup a troca não ocorre. LILICA_SEM_BACKUP=1 dispensa, por decisão sua. A
# volta segue mesmo sem backup. Ela não desfaz migração: veja
# docs/operacao/instalacao.md.
set -euo pipefail
umask 077
cd "$(dirname "${BASH_SOURCE[0]}")"

NOMES=(LILICA_API_IMAGEM LILICA_WEB_IMAGEM LILICA_BACKUP_IMAGEM)
IMAGEM_VALIDA='^ghcr\.io/[a-z0-9._/-]+@sha256:[0-9a-f]{64}$'
# Os trios de imagens da última subida saudável e da anterior a ela.
BOAS=.imagens-boas
ANTERIORES=.imagens-anteriores
compor() { docker compose -f compose.prod.yml "$@"; }

if [ ! -f .env ]; then
  echo 'erro: falta o .env nesta pasta. Veja docs/operacao/instalacao.md' >&2
  exit 2
fi

em_uso="$(for nome in "${NOMES[@]}"; do sed -n "s/^$nome=//p" .env | tail -n 1; done)"
voltar=''
imagens=("$@")
if [ "${1:-}" = '--voltar' ]; then
  voltar=1
  # Troca que falhou volta à última boa. Troca que funcionou volta à anterior.
  fonte="$BOAS"
  if [ -f "$BOAS" ] && [ "$em_uso" = "$(<"$BOAS")" ]; then
    fonte="$ANTERIORES"
  fi
  if [ ! -f "$fonte" ]; then
    echo 'erro: não há versão anterior registrada' >&2
    exit 2
  fi
  mapfile -t imagens <"$fonte"
fi
if [ "${#imagens[@]}" -ne 3 ]; then
  echo 'uso: ./implantar.sh <imagem da api> <imagem da web> <imagem do backup> | --voltar' >&2
  exit 2
fi
for imagem in "${imagens[@]}"; do
  if ! [[ "$imagem" =~ $IMAGEM_VALIDA ]]; then
    echo "erro: imagem fora do formato ghcr.io/...@sha256:...: $imagem" >&2
    exit 2
  fi
done

# Baixa antes de mexer em qualquer coisa: falha de rede não altera nada.
for imagem in "${imagens[@]}"; do
  docker image inspect "$imagem" >/dev/null 2>&1 || docker pull --quiet "$imagem"
done

# Sem o volume, é a primeira subida, e não há o que copiar.
banco="$(docker volume ls --quiet --filter label=com.docker.compose.project=lilica \
  --filter label=com.docker.compose.volume=pgdata)"
if [ -n "$banco" ] && [ "${LILICA_SEM_BACKUP:-}" != 1 ]; then
  if ! compor exec -T backup backup agora </dev/null; then
    if [ -z "$voltar" ]; then
      echo 'FALHOU: sem backup, a troca não ocorre. Nada foi alterado. Leia o log do serviço backup' >&2
      exit 1
    fi
    echo 'aviso: o backup falhou, e a volta segue sem ele' >&2
  fi
fi

cp .env .env.novo
sed -i -e "\$a\\" .env.novo # garante a quebra de linha no fim
for i in "${!NOMES[@]}"; do
  sed -i "/^${NOMES[$i]}=/d" .env.novo
  printf '%s=%s\n' "${NOMES[$i]}" "${imagens[$i]}" >>.env.novo
done
mv .env.novo .env

if ! compor up --detach --no-build --wait --wait-timeout 180 </dev/null; then
  compor ps
  echo 'FALHOU: algum serviço não ficou saudável. Leia os logs, e volte com ./implantar.sh --voltar' >&2
  exit 1
fi

novas="$(printf '%s\n' "${imagens[@]}")"
if [ -f "$BOAS" ] && [ "$(<"$BOAS")" != "$novas" ]; then
  mv "$BOAS" "$ANTERIORES"
fi
printf '%s\n' "$novas" >"$BOAS"
compor ps
