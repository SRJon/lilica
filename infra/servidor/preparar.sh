#!/usr/bin/env bash
# Prepara um servidor Ubuntu ou Debian, que já tem Docker e Nginx, para receber a Lilica.
# Execute com sudo, na pasta com lilica.conf.exemplo. Repetir não estraga nada.
#
# Uso: sudo ./preparar.sh <arquivo de respostas>
#
# O arquivo de respostas fica fora do repositório:
#   DOMINIO=app.exemplo.com.br
#   USUARIO=lilica-deploy              criado sem senha, no grupo docker
#   PASTA=/opt/lilica
#   CHAVE_SSH_PUBLICA=./deploy.pub     quem usa é o GitHub Actions
#   ENV_DE_PRODUCAO=./lilica.env       copiado só se a pasta ainda não tem .env
#   CERTIFICADO=/caminho/cert.pem      já existe no servidor
#   CERTIFICADO_CHAVE=/caminho/cert.key
#   CLOUDFLARE=sim                     o DNS passa pelo proxy da Cloudflare
#   SWAP=2G                            vazio não cria. Com swap ativo, não mexe
set -euo pipefail
umask 077

falhar() { echo "erro: $1" >&2; exit "${2:-1}"; }

[ "$(id -u)" -eq 0 ] || falhar 'execute com sudo' 2
[ -f "${1:-}" ] || falhar 'uso: sudo ./preparar.sh <arquivo de respostas>' 2
exemplo="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lilica.conf.exemplo"
[ -f "$exemplo" ] || falhar 'falta o lilica.conf.exemplo ao lado deste script' 2
cd "$(dirname "$1")"
# shellcheck source=/dev/null
. "./$(basename "$1")"

for nome in DOMINIO USUARIO PASTA CHAVE_SSH_PUBLICA ENV_DE_PRODUCAO CERTIFICADO CERTIFICADO_CHAVE; do
  [ -n "${!nome:-}" ] || falhar "falta $nome no arquivo de respostas" 2
done
[[ "$DOMINIO" =~ ^[a-z0-9.-]+$ ]] || falhar 'DOMINIO inválido' 2
[[ "$USUARIO" =~ ^[a-z][a-z0-9-]+$ ]] || falhar 'USUARIO inválido' 2
[[ "$PASTA" =~ ^/[A-Za-z0-9._/-]+$ ]] || falhar 'PASTA precisa ser um caminho absoluto simples' 2
for arquivo in "$CHAVE_SSH_PUBLICA" "$ENV_DE_PRODUCAO" "$CERTIFICADO" "$CERTIFICADO_CHAVE"; do
  [ -f "$arquivo" ] || falhar "não achei $arquivo" 2
done
ssh-keygen -l -f "$CHAVE_SSH_PUBLICA" >/dev/null || falhar 'CHAVE_SSH_PUBLICA não é chave pública' 2
for programa in docker nginx curl; do
  command -v "$programa" >/dev/null || falhar "falta o $programa" 2
done

criar_swap() {
  if [ -z "${SWAP:-}" ] || [ -n "$(swapon --show --noheadings)" ]; then return; fi
  if [ ! -f /swapfile ]; then
    fallocate -l "$SWAP" /swapfile
    chmod 600 /swapfile
    mkswap /swapfile >/dev/null
  fi
  swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >>/etc/fstab
  echo "ok  swap de $SWAP"
}

criar_usuario() {
  id "$USUARIO" >/dev/null 2>&1 || useradd --create-home --shell /bin/bash "$USUARIO"
  # O grupo docker equivale a root: a chave deste usuário vale o servidor inteiro.
  usermod --append --groups docker "$USUARIO"
  local casa
  casa="$(getent passwd "$USUARIO" | cut -d : -f 6)"
  install -d -o "$USUARIO" -g "$USUARIO" -m 700 "$casa/.ssh"
  # restrict: sem túnel, sem encaminhar agente e sem terminal.
  printf 'restrict %s\n' "$(cat "$CHAVE_SSH_PUBLICA")" >"$casa/.ssh/authorized_keys"
  chown "$USUARIO:$USUARIO" "$casa/.ssh/authorized_keys"
  echo "ok  usuário $USUARIO"
}

criar_pasta() {
  install -d -o "$USUARIO" -g "$USUARIO" -m 700 "$PASTA"
  if [ -f "$PASTA/.env" ]; then
    echo "ok  $PASTA/.env já existe, e ficou como estava"
  else
    install -o "$USUARIO" -g "$USUARIO" -m 600 "$ENV_DE_PRODUCAO" "$PASTA/.env"
    echo "ok  $PASTA/.env"
  fi
}

# Atrás do proxy, o endereço de quem acessa vem num cabeçalho. Ele só vale quando o
# pedido sai da Cloudflare: de outra origem, qualquer um escreveria o que quisesse.
faixas_da_cloudflare() {
  local faixas faixa
  faixas="$(curl -fsS --max-time 20 https://www.cloudflare.com/ips-v4 && echo &&
    curl -fsS --max-time 20 https://www.cloudflare.com/ips-v6)"
  faixas="$(sed '/^$/d' <<<"$faixas")"
  if [ -z "$faixas" ] || grep -qvE '^[0-9a-f.:]+/[0-9]{1,3}$' <<<"$faixas"; then
    falhar 'a lista de endereços da Cloudflare veio fora do formato'
  fi
  while IFS= read -r faixa; do echo "    set_real_ip_from $faixa;"; done <<<"$faixas"
  echo '    real_ip_header CF-Connecting-IP;'
}

criar_site() {
  local site=/etc/nginx/sites-available/lilica ativo=/etc/nginx/sites-enabled/lilica novo antigo=''
  novo="$(mktemp)"
  sed -e "s/SEU_DOMINIO/$DOMINIO/g" \
    -e "s|^\( *ssl_certificate \).*|\1$CERTIFICADO;|" \
    -e "s|^\( *ssl_certificate_key \).*|\1$CERTIFICADO_CHAVE;|" "$exemplo" >"$novo"
  if [ "${CLOUDFLARE:-}" = sim ]; then
    faixas_da_cloudflare >"$novo.faixas"
    sed -i "/server_tokens off;/r $novo.faixas" "$novo"
  fi
  if [ -f "$site" ]; then
    antigo="$(mktemp)"
    cp "$site" "$antigo"
  fi
  install -m 644 "$novo" "$site"
  ln -sfn "$site" "$ativo"
  if ! nginx -t 2>/dev/null; then
    nginx -t || true
    # Os outros sites do servidor não podem ficar com um Nginx que não recarrega.
    if [ -n "$antigo" ]; then cp "$antigo" "$site"; else rm -f "$site" "$ativo"; fi
    falhar 'o Nginx recusou o site da Lilica. A configuração anterior voltou'
  fi
  systemctl reload nginx
  rm -f "$novo" "$novo.faixas" ${antigo:+"$antigo"}
  echo "ok  site $DOMINIO no Nginx"
}

criar_swap
criar_usuario
criar_pasta
criar_site
echo 'Servidor pronto. Falta o deploy.'
