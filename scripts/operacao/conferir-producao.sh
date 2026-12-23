#!/usr/bin/env bash
# Confere o endereço público de fora do servidor: saúde, TLS, cabeçalhos e
# recusa sem sessão. Só faz leitura.
#
# Uso: LILICA_URL=https://<endereço> scripts/operacao/conferir-producao.sh
#
# Com LILICA_NA_ORIGEM=sim, executa no servidor e fala direto com o Nginx dele. O deploy
# usa assim, porque o proxy da frente pode barrar pedido de datacenter. Nesse modo o
# certificado não é conferido: o de origem só vale para o proxy.
set -euo pipefail

url="${LILICA_URL:-}"
url="${url%/}"
if ! [[ "$url" =~ ^https://[A-Za-z0-9.-]+(:[0-9]+)?$ ]]; then
  echo 'erro: LILICA_URL precisa ser https://<endereço>, sem caminho' >&2
  exit 2
fi

opcoes=(--silent --max-time 15)
saude='saúde da API, com TLS válido'
if [ "${LILICA_NA_ORIGEM:-}" = sim ]; then
  nome="${url#https://}"
  opcoes+=(--insecure --connect-to "${nome%:*}::127.0.0.1:")
  saude='saúde da API, na origem'
fi

base="$(mktemp -d)"
trap 'rm -rf "$base"' EXIT
falhas=0
conferir() {
  if [ "$2" = "$3" ]; then
    echo "ok      $1"
  else
    echo "FALHOU  $1: esperado $2, obtido $3"
    falhas=$((falhas + 1))
  fi
}
codigo() { curl "${opcoes[@]}" --output /dev/null --write-out '%{http_code}' "$@" || true; }
tem_cabecalho() { if grep -qiE "$1" "$base/cabecalhos"; then echo sim; else echo não; fi; }

# O curl recusa certificado vencido, de outro nome ou sem cadeia.
conferir "$saude" 200 "$(codigo "$url/api/saude")"
conferir 'a web responde' 200 "$(codigo "$url/")"
conferir 'rota da web responde o app' 200 "$(codigo "$url/remedios")"
# SECLEVEL=0 faz o próprio curl aceitar TLS 1.1. O código 35 é recusa no TLS, e
# falha de rede ou de nome sai com outro.
recusa=0
curl "${opcoes[@]}" --output /dev/null --tlsv1.0 --tls-max 1.1 \
  --ciphers DEFAULT@SECLEVEL=0 "$url/" || recusa=$?
conferir 'TLS 1.1 é recusado' 35 "$recusa"
conferir 'http vai para https' 301 "$(codigo "http://${url#https://}/")"

curl "${opcoes[@]}" --output /dev/null --dump-header "$base/cabecalhos" "$url/" || true
conferir 'cabeçalho CSP' sim "$(tem_cabecalho "^content-security-policy:.*default-src 'self'")"
conferir 'cabeçalho HSTS' sim "$(tem_cabecalho '^strict-transport-security: max-age=[1-9]')"
conferir 'cabeçalho nosniff' sim "$(tem_cabecalho '^x-content-type-options: nosniff')"
conferir 'cabeçalho Referrer-Policy' sim "$(tem_cabecalho '^referrer-policy: no-referrer')"
conferir 'a versão do Nginx não aparece' não "$(tem_cabecalho '^server: nginx/')"

conferir '/api/eu sem sessão volta 401' 401 "$(codigo "$url/api/eu")"

exit "$((falhas > 0))"
