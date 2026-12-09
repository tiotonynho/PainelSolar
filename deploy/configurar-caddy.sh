#!/usr/bin/env bash
# Gera /etc/caddy/Caddyfile a partir de deploy/Caddyfile usando o domínio de
# PUBLIC_URL em /etc/solarpro/solarpro.env (ponto único do domínio) e recarrega o Caddy.
# Rode como root sempre que mudar PUBLIC_URL:  sudo bash configurar-caddy.sh
set -euo pipefail
if [ "$(id -u)" -ne 0 ]; then echo "Rode com sudo."; exit 1; fi
HERE=$(cd "$(dirname "$0")" && pwd)
ENV_FILE=${SOLARPRO_ENV_FILE:-/etc/solarpro/solarpro.env}
TEMPLATE_DOMAIN=painelsolarbr.com.br

PUBLIC_URL=$(grep -E '^PUBLIC_URL=' "$ENV_FILE" | tail -n 1 | cut -d= -f2- | tr -d '[:space:]"'"'")
DOMAIN=$(printf '%s' "$PUBLIC_URL" | sed -E 's#^https?://##; s#[/:].*$##' | tr 'A-Z' 'a-z')
DOMAIN=${DOMAIN#www.}
if ! printf '%s' "$DOMAIN" | grep -Eq '^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$'; then
  echo "PUBLIC_URL inválido em $ENV_FILE: '$PUBLIC_URL'. Use, por exemplo, https://painelsolarbr.com.br"
  exit 1
fi
case "$PUBLIC_URL" in https://*) ;; *) echo "Atenção: PUBLIC_URL deveria começar com https://";; esac

TMP=$(mktemp)
ESCAPED=$(printf '%s' "$TEMPLATE_DOMAIN" | sed 's/[.]/[.]/g')
sed "s/$ESCAPED/$DOMAIN/g" "$HERE/Caddyfile" > "$TMP"
chmod 644 "$TMP"
# A validação abre o arquivo de log: rodar como root criaria o log com dono root e o
# serviço do Caddy (usuário caddy) não conseguiria escrever nele. Valida como caddy.
install -d -o caddy -g caddy -m 755 /var/log/caddy
[ -e /var/log/caddy/solarpro.log ] && chown caddy:caddy /var/log/caddy/solarpro.log
runuser -u caddy -- caddy validate --adapter caddyfile --config "$TMP" >/dev/null
install -m 644 "$TMP" /etc/caddy/Caddyfile
rm -f "$TMP"
if systemctl is-active --quiet caddy; then systemctl reload caddy; else systemctl restart caddy; fi
sleep 2
if ! systemctl is-active --quiet caddy; then
  journalctl -u caddy -n 20 --no-pager
  echo "O Caddy não iniciou. Veja as mensagens acima."
  exit 1
fi
echo "Caddy configurado para https://$DOMAIN (www.$DOMAIN redireciona para ele)."
