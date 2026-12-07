#!/usr/bin/env bash
# Instala ou atualiza o SolarPro no servidor. Rode como root (sudo).
#
#   sudo bash atualizar.sh                       # forma (a): puxa o GitHub (git pull em /opt/solarpro/repo)
#   sudo bash atualizar.sh /root/solarpro-abc123.zip   # forma (b): usa um pacote gerado por gerar-pacote.js
#
# Passos: prepara a nova versão numa pasta separada, roda os testes, troca a
# versão ativa, reinicia e confere se o site responde. Se algo falhar, a versão
# anterior continua (ou volta a ser) a ativa. Guarda as 3 últimas versões.
set -euo pipefail

BASE=/opt/solarpro
REPO=$BASE/repo
RELEASES=$BASE/releases
CURRENT=$BASE/app
BRANCH=${SOLARPRO_BRANCH:-feat/simulador-publico}
PORT=$(grep -E '^PORT=' /etc/solarpro/solarpro.env 2>/dev/null | cut -d= -f2 || true)
PORT=${PORT:-8080}

if [ "$(id -u)" -ne 0 ]; then echo "Rode com sudo."; exit 1; fi
mkdir -p "$RELEASES"
STAMP=$(date +%Y%m%d-%H%M%S)
NEW=$RELEASES/$STAMP
mkdir -p "$NEW"

if [ $# -ge 1 ]; then
  PACKAGE=$1
  [ -f "$PACKAGE" ] || { echo "Pacote não encontrado: $PACKAGE"; exit 1; }
  echo "==> Usando o pacote $PACKAGE"
  unzip -q "$PACKAGE" -d "$NEW"
else
  [ -d "$REPO/.git" ] || { echo "Não há clone em $REPO. Veja o passo 6 do deploy/README.md."; exit 1; }
  echo "==> Baixando a versão mais recente do branch $BRANCH"
  git -C "$REPO" fetch --quiet origin "$BRANCH"
  git -C "$REPO" checkout --quiet "$BRANCH"
  git -C "$REPO" reset --quiet --hard "origin/$BRANCH"
  git -C "$REPO" archive HEAD | tar -x -C "$NEW"
fi

for forbidden in .env .data; do
  if [ -e "$NEW/$forbidden" ]; then echo "O pacote contém $forbidden; removendo."; rm -rf "${NEW:?}/$forbidden"; fi
done

echo "==> Rodando os testes"
if ! (cd "$NEW" && node --test tests/*.test.js > "$NEW/test-output.log" 2>&1); then
  tail -n 40 "$NEW/test-output.log"
  echo "Testes falharam. Nada foi alterado no site. Versão descartada: $NEW"
  rm -rf "$NEW"
  exit 1
fi
grep -E '^ℹ (tests|pass|fail)' "$NEW/test-output.log" || true
rm -rf "$NEW/tests/tmp"

chown -R root:root "$NEW"
chmod -R a+rX,go-w "$NEW"

PREVIOUS=$(readlink -f "$CURRENT" 2>/dev/null || true)
ln -sfn "$NEW" "$CURRENT.tmp" && mv -Tf "$CURRENT.tmp" "$CURRENT"
echo "==> Reiniciando o serviço"
systemctl restart solarpro

for attempt in $(seq 1 15); do
  if curl -fsS -o /dev/null "http://127.0.0.1:$PORT/simular"; then
    echo "==> Versão $STAMP no ar."
    ls -1dt "$RELEASES"/*/ | tail -n +4 | xargs -r rm -rf
    exit 0
  fi
  sleep 2
done

echo "O site não respondeu após a atualização."
if [ -n "$PREVIOUS" ] && [ -d "$PREVIOUS" ]; then
  echo "==> Voltando para a versão anterior: $PREVIOUS"
  ln -sfn "$PREVIOUS" "$CURRENT.tmp" && mv -Tf "$CURRENT.tmp" "$CURRENT"
  systemctl restart solarpro
fi
journalctl -u solarpro -n 30 --no-pager || true
exit 1
