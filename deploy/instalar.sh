#!/usr/bin/env bash
# Preparação inicial do servidor Ubuntu 24.04 para o SolarPro. Rode UMA vez, como root:
#   sudo bash instalar.sh              (dentro da pasta deploy do projeto)
# Instala Node 24, Caddy, firewall e atualizações automáticas de segurança; cria o
# usuário sem privilégios "solarpro", as pastas, o arquivo de configuração e os serviços.
set -euo pipefail
if [ "$(id -u)" -ne 0 ]; then echo "Rode com sudo."; exit 1; fi
HERE=$(cd "$(dirname "$0")" && pwd)

echo "==> Atualizando o sistema"
apt-get update
DEBIAN_FRONTEND=noninteractive apt-get -y upgrade
DEBIAN_FRONTEND=noninteractive apt-get install -y curl git unzip ca-certificates gnupg ufw unattended-upgrades debian-keyring debian-archive-keyring apt-transport-https

echo "==> Instalando o Node.js 24 (NodeSource)"
if ! node --version 2>/dev/null | grep -q '^v24\.'; then
  curl -fsSL https://deb.nodesource.com/setup_24.x | bash -
  apt-get install -y nodejs
fi
node --version

echo "==> Instalando o Caddy (repositório oficial)"
if ! command -v caddy >/dev/null; then
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update
  apt-get install -y caddy
fi

echo "==> Fuso horário (backup às 03:15 no horário de Brasília)"
timedatectl set-timezone America/Sao_Paulo

echo "==> Atualizações automáticas de segurança"
dpkg-reconfigure -f noninteractive unattended-upgrades

echo "==> Usuário e pastas"
id solarpro >/dev/null 2>&1 || useradd --system --home-dir /var/lib/solarpro --shell /usr/sbin/nologin solarpro
install -d -o solarpro -g solarpro -m 700 /var/lib/solarpro /var/backups/solarpro
install -d -o root -g root -m 755 /opt/solarpro /opt/solarpro/releases
install -d -o root -g solarpro -m 750 /etc/solarpro
if [ ! -f /etc/solarpro/solarpro.env ]; then
  install -o root -g solarpro -m 640 "$HERE/producao.env.example" /etc/solarpro/solarpro.env
  echo "    Criado /etc/solarpro/solarpro.env a partir do modelo. Revise antes de abrir o site."
fi

echo "==> Serviços"
install -m 644 "$HERE/solarpro.service" "$HERE/solarpro-backup.service" "$HERE/solarpro-backup.timer" /etc/systemd/system/
install -m 755 "$HERE/atualizar.sh" /usr/local/bin/solarpro-atualizar
systemctl daemon-reload
systemctl enable solarpro
# --now: o timer do backup passa a contar já, sem esperar o próximo reinício.
systemctl enable --now solarpro-backup.timer

echo "==> Caddy (domínio lido de PUBLIC_URL em /etc/solarpro/solarpro.env)"
bash "$HERE/configurar-caddy.sh"

echo "==> Firewall"
bash "$HERE/firewall.sh"

echo
echo "Pronto. Próximos passos (deploy/README.md): revisar /etc/solarpro/solarpro.env,"
echo "instalar a versão do site com solarpro-atualizar e criar o administrador."
