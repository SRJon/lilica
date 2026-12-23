#!/usr/bin/env bash
# Prova o infra/servidor/preparar.sh num Ubuntu descartável, com Nginx de verdade.
# docker, systemctl e curl são falsos: não há Docker, systemd nem rede externa ali.
set -euo pipefail

raiz="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
docker run --rm --interactive --memory 512m --volume "$raiz/infra/servidor:/origem:ro" \
  ubuntu:24.04 bash -euo pipefail <<'DENTRO'
export DEBIAN_FRONTEND=noninteractive
{ apt-get update && apt-get install -y --no-install-recommends nginx openssl openssh-client; } >/dev/null 2>&1 </dev/null
falsos=/usr/local/bin
printf '#!/bin/sh\n' >$falsos/docker
printf '#!/bin/sh\necho "$*" >>/tmp/systemctl\n' >$falsos/systemctl
printf '#!/bin/sh\ncase "$*" in *v4) printf 192.0.2.0/24 ;; *) printf "${FAIXA6:-2001:db8::/32}" ;; esac\n' >$falsos/curl
chmod +x $falsos/*
groupadd docker
mkdir /envio && cd /envio && cp /origem/preparar.sh /origem/lilica.conf.exemplo .
ssh-keygen -q -t ed25519 -N '' -f deploy </dev/null
openssl req -x509 -newkey rsa:2048 -nodes -subj /CN=teste -days 1 -keyout /etc/ssl/t.key -out /etc/ssl/t.pem 2>/dev/null </dev/null
echo 'LILICA_DB_SENHA=primeira' >lilica.env
cat >respostas.env <<'FIM'
DOMINIO=lilica.exemplo.com.br
USUARIO=lilica-deploy
PASTA=/opt/lilica
CHAVE_SSH_PUBLICA=./deploy.pub
ENV_DE_PRODUCAO=./lilica.env
CERTIFICADO=/etc/ssl/t.pem
CERTIFICADO_CHAVE=/etc/ssl/t.key
CLOUDFLARE=sim
SWAP=
FIM

falhas=0
conferir() { if eval "$2"; then echo "ok      $1"; else echo "FALHOU  $1"; falhas=1; fi; }
site=/etc/nginx/sites-available/lilica

./preparar.sh respostas.env </dev/null
conferir 'pasta fechada, do usuário do deploy' '[ "$(stat -c "%U %a" /opt/lilica)" = "lilica-deploy 700" ]'
conferir '.env fechado' '[ "$(stat -c "%U %a" /opt/lilica/.env)" = "lilica-deploy 600" ]'
conferir 'usuário no grupo docker' 'id -nG lilica-deploy | grep -qw docker'
conferir 'chave restrita' 'grep -q "^restrict ssh-ed25519 " /home/lilica-deploy/.ssh/authorized_keys'
conferir 'domínio e certificado no site' '! grep -qE "SEU_DOMINIO|letsencrypt" $site && grep -q "ssl_certificate_key /etc/ssl/t.key;" $site'
conferir 'faixas da Cloudflare, IPv4 e IPv6' '[ "$(grep -c set_real_ip_from $site)" = 2 ] && grep -q "real_ip_header CF-Connecting-IP;" $site'
conferir 'Nginx recarregado' 'grep -q "reload nginx" /tmp/systemctl'

echo 'LILICA_DB_SENHA=segunda' >lilica.env
cp $site /tmp/antes
./preparar.sh respostas.env >/dev/null </dev/null
conferir 'repetir mantém o .env e o site' 'grep -q primeira /opt/lilica/.env && cmp -s $site /tmp/antes'

sed -i 's|^CERTIFICADO=.*|CERTIFICADO=/envio/lilica.env|' respostas.env
conferir 'site recusado pelo Nginx sai com erro' '! ./preparar.sh respostas.env >/dev/null 2>&1 </dev/null'
conferir 'e a configuração anterior volta' 'cmp -s $site /tmp/antes && nginx -t 2>/dev/null'
sed -i 's|^CERTIFICADO=.*|CERTIFICADO=/etc/ssl/t.pem|' respostas.env
conferir 'lista estranha da Cloudflare não entra no Nginx' '! FAIXA6="<html>" ./preparar.sh respostas.env >/dev/null 2>&1 </dev/null && cmp -s $site /tmp/antes'
exit "$falhas"
DENTRO
