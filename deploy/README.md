# Publicar o simulador em painelsolarbr.com.br

Guia passo a passo para colocar o SolarPro num servidor próprio (VPS) com Ubuntu 24.04, no domínio principal **painelsolarbr.com.br**. O endereço com `www` redireciona para ele, e a raiz leva direto ao simulador. O link da bio do Instagram é **https://painelsolarbr.com.br/simular** (ou só **https://painelsolarbr.com.br**). Foi escrito para quem não é da área de TI: siga na ordem e copie os comandos exatamente como estão.

> **Importante:** publicar coloca na internet o SolarPro inteiro (painel, propostas, contratos, equipe e leads), não só o simulador. Por isso a configuração de produção deixa público apenas o **/simular**, a página de **privacidade** e a **tela de login** do painel. Todo o resto exige entrar com e-mail e senha. Os links de proposta para clientes, o portal e os diagnósticos ficam desligados até você ligá-los (veja o passo 6).

## O que você vai precisar

- Um servidor VPS com **Ubuntu 24.04**, mínimo de **1 vCPU, 1 GB de RAM e 20 GB de disco**, de preferência com datacenter no Brasil (São Paulo).
- Acesso ao painel de DNS do domínio **painelsolarbr.com.br** (Registro.br ou onde o domínio estiver).
- Este computador, com o projeto, para enviar o código (ou acesso ao GitHub).
- Uns 40 minutos.

### Custo estimado

| Item | Valor aproximado |
| --- | --- |
| VPS 1 vCPU / 1 GB (Vultr, Hostinger, Magalu Cloud, Locaweb e outras) | R$ 30 a R$ 60 por mês |
| Backup/snapshot oferecido pelo provedor (opcional, recomendado) | + R$ 5 a R$ 15 por mês |
| Certificado HTTPS (Let's Encrypt, automático pelo Caddy) | grátis |
| Domínio .com.br (se ainda não tiver) | cerca de R$ 40 por ano no Registro.br |

Os valores são estimativas de dezembro de 2026. Confira o preço na hora de contratar.

## Arquivos desta pasta

| Arquivo | Para que serve |
| --- | --- |
| `instalar.sh` | Prepara o servidor uma vez: Node 24, Caddy, firewall, usuário `solarpro`, pastas e serviços |
| `atualizar.sh` | Instala ou atualiza a versão do site: roda os testes antes, reinicia e volta à versão anterior se algo falhar. Fica instalado como `solarpro-atualizar` |
| `solarpro.service` | Serviço do systemd: roda o site com o usuário sem privilégios `solarpro` e reinicia sozinho |
| `Caddyfile` | Modelo do Caddy: HTTPS automático, `www` redirecionando (301) para o domínio principal e repasse para o site na porta local 8080 |
| `configurar-caddy.sh` | Gera `/etc/caddy/Caddyfile` com o domínio de `PUBLIC_URL` e recarrega o Caddy |
| `firewall.sh` | Firewall: libera só as portas 22 (SSH), 80 e 443 |
| `solarpro-backup.service` e `solarpro-backup.timer` | Backup diário do banco às 03:15, guardando 14 dias |
| `backup-db.js` | Faz o backup com a API de backup do SQLite (segura com o site no ar) |
| `criar-admin.js` | Cria a conta administradora no servidor |
| `gerar-pacote.js` | Gera, neste computador, o pacote .zip do projeto (sem `.env`, `.data/` e `node_modules`) |
| `producao.env.example` | Modelo da configuração de produção (sem senhas nem segredos) |
| `avaliacoes.example.json` | Modelo do arquivo de avaliações do Google mostradas no simulador (os textos reais ficam só no servidor) |

## Passo 1 — Contratar o servidor

1. No provedor escolhido, crie um servidor (pode aparecer como "VPS", "instância" ou "droplet") com **Ubuntu 24.04 LTS**, 1 vCPU e 1 GB de RAM, na região **São Paulo** se houver.
2. Se o provedor oferecer "backups automáticos" ou "snapshots", ative. É uma segunda proteção além do backup diário do banco.
3. Anote o **endereço IP** do servidor (algo como `203.0.113.10`) e a **senha de root** (ou cadastre sua chave SSH, se souber fazer isso).

## Passo 2 — Apontar o DNS

O domínio está no Registro.br, com o DNS do próprio Registro.br. Hoje `painelsolarbr.com.br` e `www` apontam para `185.158.133.1`, um serviço antigo que não funciona mais. Não há site a preservar: basta trocar o destino.

1. Entre em [registro.br](https://registro.br) com a conta do titular do domínio.
2. Abra **painelsolarbr.com.br**, depois **DNS** e **Editar zona**.
3. **Altere** as entradas que já existem (não crie duplicadas):

   | Tipo | Nome | Valor hoje | Novo valor |
   | --- | --- | --- | --- |
   | A | *(em branco)* — o próprio painelsolarbr.com.br | `185.158.133.1` | o IP da VPS |
   | A | `www` | `185.158.133.1` | o IP da VPS |

   Se a entrada do `www` for do tipo **CNAME**, não a transforme em A: deixe-a apontando para `painelsolarbr.com.br`.
4. **Não apague** as entradas de e-mail, se houver: tipo **MX**, e **TXT** com SPF (`v=spf1 ...`), DKIM ou DMARC. Elas não interferem no site.
5. Se existirem entradas **AAAA** (IPv6) para o domínio ou o `www` apontando para o serviço antigo, remova-as, ou troque pelo IPv6 da VPS se você souber qual é. Uma AAAA antiga impede o certificado HTTPS. Se houver uma entrada **CAA**, ela precisa permitir `letsencrypt.org`.
6. Salve a zona.

Para conferir (pode levar de alguns minutos a algumas horas), no PowerShell deste computador:

```powershell
nslookup painelsolarbr.com.br
nslookup www.painelsolarbr.com.br
```

As duas respostas devem mostrar o IP da VPS, e não mais `185.158.133.1`. O HTTPS só funciona depois disso.

## Passo 3 — Entrar no servidor

No PowerShell deste computador (troque pelo IP real):

```powershell
ssh root@203.0.113.10
```

Na primeira vez, responda `yes` e digite a senha de root. Os comandos dos passos seguintes são digitados **no servidor**, a não ser quando estiver escrito "neste computador".

## Passo 4 — Levar o código ao servidor

Escolha **uma** das duas formas.

### Forma (a): pelo GitHub

1. **Neste computador**, envie o branch ao GitHub (pelo GitHub Desktop, VS Code ou pelo terminal):

   ```powershell
   git push -u origin feat/simulador-publico
   ```

2. **No servidor**, se o repositório for privado, crie uma chave só de leitura para o servidor:

   ```bash
   ssh-keygen -t ed25519 -N "" -f /root/.ssh/solarpro_deploy
   cat /root/.ssh/solarpro_deploy.pub
   ```

   Copie a linha que aparecer e cadastre no GitHub em *Settings → Deploy keys → Add deploy key* do repositório (deixe **Allow write access** desmarcado). Depois:

   ```bash
   printf 'Host github.com\n  IdentityFile /root/.ssh/solarpro_deploy\n' >> /root/.ssh/config
   ```

3. Baixe o projeto (troque `USUARIO/REPOSITORIO` pelo endereço real):

   ```bash
   apt-get update && apt-get install -y git
   mkdir -p /opt/solarpro
   git clone --branch feat/simulador-publico git@github.com:USUARIO/REPOSITORIO.git /opt/solarpro/repo
   ```

   A pasta dos scripts será `/opt/solarpro/repo/deploy`.

### Forma (b): por pacote .zip

1. **Neste computador**, na pasta do projeto:

   ```powershell
   node deploy/gerar-pacote.js
   ```

   Ele cria `dist\solarpro-XXXXXXX.zip` só com os arquivos do último commit. `.env`, `.data/` e `node_modules` nunca entram.

2. Envie ao servidor (troque o nome do arquivo e o IP):

   ```powershell
   scp dist\solarpro-XXXXXXX.zip root@203.0.113.10:/root/
   ```

3. **No servidor**, descompacte:

   ```bash
   apt-get update && apt-get install -y unzip
   unzip -q /root/solarpro-XXXXXXX.zip -d /root/solarpro-pacote
   ```

   A pasta dos scripts será `/root/solarpro-pacote/deploy`.

## Passo 5 — Preparar o servidor

Rode o instalador a partir da pasta `deploy` da forma que você escolheu:

```bash
bash /opt/solarpro/repo/deploy/instalar.sh        # forma (a)
bash /root/solarpro-pacote/deploy/instalar.sh     # forma (b)
```

Ele demora alguns minutos e faz o seguinte:

- atualiza o Ubuntu e liga as atualizações automáticas de segurança;
- instala o Node.js 24 e o Caddy;
- cria o usuário `solarpro`, que não tem senha nem acesso de administrador;
- cria as pastas `/opt/solarpro` (código), `/var/lib/solarpro` (banco) e `/var/backups/solarpro` (backups);
- cria a configuração `/etc/solarpro/solarpro.env` a partir do modelo;
- instala os serviços, o Caddy e o firewall, que libera só as portas 22, 80 e 443.

## Passo 6 — Revisar a configuração

```bash
nano /etc/solarpro/solarpro.env
```

Confira principalmente:

- `SIMULADOR_SC_WHATSAPP` e `SIMULADOR_MG_WHATSAPP`: os números que recebem as mensagens de cada praça, com DDD (SC `48991601152`, Sul de Minas `35984092508`).
- Custo do kit, imposto, tarifas e Fio B: já vêm com os valores aprovados para as duas praças. Revise os valores de cada distribuidora a cada reajuste: Cemig em maio e Celesc em agosto (veja "Distribuidoras e Fio B" no README principal).
- `PUBLIC_URL=https://painelsolarbr.com.br`: o domínio do site. É o único lugar onde ele é definido. Se um dia mudar, rode `bash /opt/solarpro/app/deploy/configurar-caddy.sh` e `systemctl restart solarpro`.
- `PUBLIC_FEATURES=simulador,cliente`: deixa públicos o simulador (a raiz `/` leva para `/simular`) e os **links de proposta e contrato** enviados aos clientes (`/cliente.html#...`). Só com `simulador`, o link que o painel gera abre a página "Não encontrado" para o cliente.

  Servidor instalado antes desta mudança (o arquivo de configuração não é reescrito ao atualizar): edite `/etc/solarpro/solarpro.env`, troque a linha por `PUBLIC_FEATURES=simulador,cliente`, salve e rode `systemctl restart solarpro`. Os links já enviados voltam a funcionar enquanto a proposta não vencer.

Para salvar no `nano`: `Ctrl+O`, `Enter`, depois `Ctrl+X` para sair. As únicas chaves deste arquivo são as do aviso de lead novo (Resend e CallMeBot), que podem ser preenchidas depois: veja "Aviso de lead novo" mais abaixo.

## Passo 7 — Instalar a versão do site

```bash
solarpro-atualizar                                  # forma (a): usa o GitHub
solarpro-atualizar /root/solarpro-XXXXXXX.zip       # forma (b): usa o pacote
```

O script roda todos os testes antes de colocar a versão no ar. Se algum teste falhar, nada muda. No fim deve aparecer `Versão ... no ar.`

## Passo 8 — Criar a conta administradora

Por segurança, o site publicado **não** permite criar o primeiro administrador pelo navegador, e não existe senha padrão. Até a conta ser criada, o painel fica bloqueado. Crie a conta no servidor, por SSH ou pelo **Terminal** do navegador no painel da Hostinger (VPS → Terminal), trocando nome e e-mail:

```bash
cd /opt/solarpro/app
sudo -u solarpro env SOLARPRO_DATA_DIR=/var/lib/solarpro node deploy/criar-admin.js --nome "Seu Nome" --email voce@painelsolarbr.com.br
```

Digite uma senha forte duas vezes (mínimo de 10 caracteres; ela não aparece na tela). Recomendado: crie também um **segundo administrador** para recuperar o acesso se uma senha for perdida (some `--adicional` ao comando). Os vendedores são cadastrados depois, pelo menu **Equipe** do painel.

## Passo 9 — Ligar o HTTPS e testar

```bash
systemctl status caddy solarpro --no-pager
```

O instalador já configurou o Caddy com o domínio de `PUBLIC_URL`. Com o DNS já apontado (passo 2), o Caddy obtém os certificados de `painelsolarbr.com.br` e `www.painelsolarbr.com.br` sozinho, em menos de um minuto. Se o DNS ainda não tiver atualizado, ele tenta de novo automaticamente. Teste no celular e no computador:

1. `https://painelsolarbr.com.br` abre o simulador (a raiz leva direto para `/simular`). O link da bio do Instagram é `https://painelsolarbr.com.br/simular`, ou só o domínio.
2. Faça uma simulação com seus dados: aparecem a faixa de preço e o botão do WhatsApp, que abre a conversa com a mensagem pronta.
3. Entre em `https://painelsolarbr.com.br/app` com o administrador: a simulação aparece em **Leads** com a origem "simulador". Se o aviso de lead novo já estiver configurado, chegam também o email e o WhatsApp.
4. `http://painelsolarbr.com.br` (sem o "s") deve mudar sozinho para `https://`.
5. `https://www.painelsolarbr.com.br/simular` deve mudar sozinho para `https://painelsolarbr.com.br/simular`.
6. `https://painelsolarbr.com.br/portico-solar` deve mostrar "Não encontrado", porque essa página não está publicada.
7. Teste o backup agora, sem esperar a madrugada:

   ```bash
   systemctl start solarpro-backup.service
   ls -lh /var/backups/solarpro
   ```

## Atualizar o site depois

- Forma (a): faça push do branch neste computador e, no servidor, rode `solarpro-atualizar`.
- Forma (b): gere um novo pacote (`node deploy/gerar-pacote.js`), envie com `scp` e rode `solarpro-atualizar /root/solarpro-NOVO.zip`.

O script guarda as 3 últimas versões em `/opt/solarpro/releases`. Se o site não responder depois de reiniciar, ele volta sozinho para a versão anterior.

## Avaliações do Google no simulador

O simulador mostra avaliações de clientes copiadas do Google, lidas do arquivo `/var/lib/solarpro/avaliacoes.json` (variável `SIMULADOR_AVALIACOES_ARQUIVO`). Sem esse arquivo a seção simplesmente não aparece. Na primeira vez:

```bash
cp /opt/solarpro/app/deploy/avaliacoes.example.json /var/lib/solarpro/avaliacoes.json
nano /var/lib/solarpro/avaliacoes.json   # apague a linha "exemplo": true e cole os textos reais
chown solarpro:solarpro /var/lib/solarpro/avaliacoes.json && chmod 640 /var/lib/solarpro/avaliacoes.json
node -e "JSON.parse(require('fs').readFileSync('/var/lib/solarpro/avaliacoes.json','utf8'))" && echo JSON ok
```

Para atualizar depois (nova avaliação, nova nota média ou total), edite o mesmo arquivo: o site relê sozinho, sem reiniciar. Se o JSON ficar inválido a seção some e o motivo aparece em `journalctl -u solarpro`. Detalhes do formato em "Avaliações do Google" no README principal.

## Aviso de lead novo (email e WhatsApp)

A cada lead novo (simulação ou formulário), o site manda um aviso com protocolo, nome, telefone, cidade, praça, serviço e o link do painel:

- **email**, pelo Resend, para `NOTIFICACAO_EMAIL_PARA` (no modelo: gotextecnologia@gmail.com);
- **WhatsApp**, pelo CallMeBot: lead de **SC** vai para (48) 9 9160-1152, de **MG** para (35) 9 8409-2508, e um lead sem praça vai para os dois.

O aviso só sai **depois** de o lead estar gravado e não atrasa a resposta ao cliente. Se o Resend ou o CallMeBot falharem, o lead continua no painel e o erro fica em `journalctl -u solarpro`. Um canal com a chave vazia fica desligado, por isso pode ligar um de cada vez.

Os dois serviços são grátis: o Resend até 3.000 emails por mês e o CallMeBot sem limite fixo. O CallMeBot **não é oficial**: pode ficar fora do ar sem aviso, e por isso o email serve de rede de segurança. Ele recebe o nome e o telefone do cliente, e não tem nenhum acesso ao seu WhatsApp (só envia mensagens para o seu número).

### 1. Criar a conta no Resend

1. Entre em [resend.com](https://resend.com) e crie a conta (pode ser com o Google). O plano **Free** basta.
2. Menu **Domains** → **Add Domain**: escreva `painelsolarbr.com.br` e, em *Region*, escolha **São Paulo (sa-east-1)** se aparecer.
3. O Resend mostra uma lista de registos DNS (normalmente um **MX** e um **TXT** em `send`, um **TXT** em `resend._domainkey` e, opcional, um **TXT** em `_dmarc`). Deixe essa página aberta.

### 2. Verificar o domínio no Registro.br

1. Entre em [registro.br](https://registro.br) → **painelsolarbr.com.br** → **DNS** → **Editar zona**.
2. Para cada registo do Resend clique em **Nova entrada** e copie exatamente o **Tipo**, o **Nome** e o **Valor** (no MX, também a prioridade, normalmente `10`). No campo Nome do Registro.br escreva só a parte antes do domínio, por exemplo `send` ou `resend._domainkey`.
3. **Não apague nem altere** as entradas `A` do site (passo 2) nem outras que já existam. Salve a zona.
4. Volte ao Resend e clique em **Verify DNS Records**. Pode levar de alguns minutos a algumas horas. Quando o domínio aparecer como **Verified**, siga em frente.
5. Menu **API Keys** → **Create API Key**: nome `painelsolar`, permissão **Sending access**, domínio `painelsolarbr.com.br`. Copie a chave (começa com `re_`). Ela só aparece uma vez.

### 3. Ativar o CallMeBot em cada celular

Repita em **cada um** dos dois celulares, o de SC (48) 9 9160-1152 e o de MG (35) 9 8409-2508:

1. Abra [callmebot.com/blog/free-api-whatsapp-messages](https://www.callmebot.com/blog/free-api-whatsapp-messages/) e guarde nos contactos o número do bot indicado lá (ele muda de vez em quando, por isso use sempre o da página).
2. No WhatsApp desse celular, envie para esse contacto a mensagem: `I allow callmebot to send me messages`
3. Em poucos minutos chega a resposta com a sua **apikey** (um número). Anote-a: a do celular de SC e a do de MG são diferentes.

### 4. Pôr as chaves no servidor

```bash
nano /etc/solarpro/solarpro.env
```

No fim do arquivo fica o bloco `# ---- Aviso de lead novo` (num servidor instalado antes desta versão ele não existe: copie-o de `/opt/solarpro/app/deploy/producao.env.example` e cole no fim). Preencha:

```ini
RESEND_API_KEY=re_xxxxxxxxxxxxxxxx
NOTIFICACAO_EMAIL_PARA=gotextecnologia@gmail.com
NOTIFICACAO_EMAIL_DE=Painel Solar <leads@painelsolarbr.com.br>
CALLMEBOT_APIKEY_SC=1234567
CALLMEBOT_APIKEY_MG=7654321
```

Sem aspas e sem espaços ao redor do `=`. `NOTIFICACAO_WHATSAPP_SC` e `NOTIFICACAO_WHATSAPP_MG` podem ficar vazios: usam os mesmos números de `SIMULADOR_SC_WHATSAPP` e `SIMULADOR_MG_WHATSAPP`. Salve (`Ctrl+O`, `Enter`, `Ctrl+X`) e confira que o arquivo continua protegido:

```bash
chown root:solarpro /etc/solarpro/solarpro.env && chmod 640 /etc/solarpro/solarpro.env
```

### 5. Reiniciar e testar

```bash
systemctl restart solarpro
systemctl status solarpro --no-pager
```

Faça uma simulação em `https://painelsolarbr.com.br/simular`, com uma cidade de cada praça. Em menos de um minuto devem chegar o email e o WhatsApp da praça certa. Na primeira vez, o email pode cair no **Spam** do Gmail: marque-o como "Não é spam". Se não chegar nada:

```bash
journalctl -u solarpro -n 50 --no-pager | grep "aviso de lead"
```

| Mensagem no log | O que fazer |
| --- | --- |
| `email falhou ... Resend respondeu 401` ou `403` | `RESEND_API_KEY` errada, domínio ainda não verificado no Resend, ou `NOTIFICACAO_EMAIL_DE` com outro domínio. Veja o motivo em resend.com → **Logs** |
| `email falhou ... Resend respondeu 422` | `NOTIFICACAO_EMAIL_PARA` ou `NOTIFICACAO_EMAIL_DE` mal escrito |
| `whatsapp SC falhou ...` (ou `MG`) | Apikey errada para esse celular, ou o CallMeBot está fora do ar. O lead está no painel |
| Nenhuma linha e nada chega | Variáveis vazias ou o serviço não foi reiniciado |

Para desligar um canal, apague a chave dele e reinicie.

## Backups

- O backup roda todo dia às 03:15, em `/var/backups/solarpro`, e guarda 14 dias. Ele usa a API de backup do SQLite, segura com o site no ar, e confere a integridade de cada cópia.
- Para ver quando foi o último: `systemctl list-timers solarpro-backup.timer`.
- **Guarde também uma cópia fora do servidor** de tempos em tempos. Neste computador:

  ```powershell
  scp root@203.0.113.10:/var/backups/solarpro/contracts-AAAAMMDD-HHMMSS.sqlite .
  ```

- Para **restaurar** um backup (troque o nome do arquivo):

  ```bash
  systemctl stop solarpro
  cp /var/lib/solarpro/contracts.sqlite /root/contracts-antes-da-restauracao.sqlite
  rm -f /var/lib/solarpro/contracts.sqlite-wal /var/lib/solarpro/contracts.sqlite-shm
  cp /var/backups/solarpro/contracts-AAAAMMDD-HHMMSS.sqlite /var/lib/solarpro/contracts.sqlite
  chown solarpro:solarpro /var/lib/solarpro/contracts.sqlite && chmod 600 /var/lib/solarpro/contracts.sqlite
  systemctl start solarpro
  ```

## Segurança: o que já vem configurado

- Só o simulador, a privacidade e a tela de login ficam públicos. Painel, leads, propostas, contratos, equipe e administração exigem login.
- Senhas guardadas com scrypt. Não há senha padrão, e a primeira conta só pode ser criada no servidor.
- Cookie de sessão `HttpOnly`, `SameSite=Strict` e `Secure` (só trafega por HTTPS).
- Cabeçalhos de segurança: Content-Security-Policy, proteção contra a página ser aberta dentro de outro site, `nosniff`, `Referrer-Policy` e HSTS.
- Limite de tentativas por IP real do visitante (o Caddy informa o IP e o site só confia nessa informação quando ela vem do próprio Caddy): simulações, login e formulários.
- O site escuta apenas internamente (127.0.0.1:8080); da internet só se chega pelo Caddy.
- Serviço com usuário sem privilégios, que só escreve na pasta do banco. Firewall com as portas 22, 80 e 443. Atualizações automáticas de segurança do Ubuntu.

### Recomendações

- Use senhas fortes e diferentes para o root do servidor e para as contas do painel.
- Se souber usar chave SSH, cadastre a sua e desative o login por senha do SSH (`PasswordAuthentication no` em `/etc/ssh/sshd_config`). Faça isso só depois de confirmar que entra com a chave, para não perder o acesso.
- Revise os valores do Fio B a cada reajuste anual da Celesc (próximo em agosto de 2027).

## Se algo der errado

| Sintoma | O que fazer |
| --- | --- |
| O navegador diz que o site não é seguro ou não abre | O DNS do domínio ou do `www` ainda não aponta para a VPS, ou sobrou uma entrada AAAA antiga (passo 2). Confira com `nslookup` e veja `journalctl -u caddy -n 50 --no-pager`. O Caddy tenta de novo sozinho; se quiser forçar, rode `systemctl restart caddy` |
| Ainda aparece o site antigo ou o erro 409 | O DNS ainda não atualizou no seu computador ou provedor. Aguarde e teste no celular usando a rede 4G |
| "502 Bad Gateway" | O site parou. Veja `journalctl -u solarpro -n 50 --no-pager` e rode `systemctl restart solarpro` |
| `solarpro-atualizar` diz que os testes falharam | Nada foi alterado no site. Envie a saída para quem cuida do código |
| Esqueceu a senha do administrador | Entre com o segundo administrador e redefina pelo menu **Equipe**, ou crie outro com `criar-admin.js --adicional` |
| Muitas mensagens "Muitas simulações em pouco tempo" | Aumente `SIMULADOR_LIMITE_POR_IP` em `/etc/solarpro/solarpro.env` e rode `systemctl restart solarpro` |
