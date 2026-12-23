# Notificação de lead novo (email e WhatsApp): investigação e proposta

Estado: **fase 1 implementada** (Resend + CallMeBot) em `lead-notifier.js`, com testes em `tests/lead-notifier.test.js` e guia do dono em `deploy/README.md` ("Aviso de lead novo"). A fase 2 (Cloud API da Meta) ainda não foi feita: entra como outro transporte em `whatsappTransports`, escolhido por `WHATSAPP_TRANSPORTE`. Proposta original: 23/12/2026.

## 1. A aplicação hoje

**O que é.** SolarPro / Painel Solar: o sistema comercial da Pórtico Solar Energy (propostas, contratos, equipe e leads), mais páginas públicas. A peça pública principal é o **simulador** em `/simular` (link da bio do Instagram), com duas praças: **SC** (Grande Florianópolis, Celesc, atendida pela GoTex IT Ltda) e **MG** (Sul de Minas, Cemig).

**Stack.**
- Node.js 24, servidor HTTP próprio (`server.js`), **sem dependências npm** (o README diz "Não há dependências npm para instalar", e o deploy não roda `npm install`).
- Banco SQLite (`node:sqlite`), síncrono, em `SOLARPRO_DATA_DIR` (`/var/lib/solarpro` em produção).
- Front-end em HTML/JS/CSS estático, servido pelo mesmo Node.

**Onde está alojada.** **Não é na Vercel.** Fica numa **VPS Ubuntu 24.04** própria (ver `deploy/README.md`), com o serviço systemd `solarpro.service` e o Caddy à frente (HTTPS do Let's Encrypt), no domínio `painelsolarbr.com.br`. A configuração fica em `/etc/solarpro/solarpro.env`; o modelo está em `deploy/producao.env.example`. Em produção, `PUBLIC_FEATURES=simulador`: só o simulador, a privacidade e o login estão abertos ao público.

**Onde entram os leads.**

| Entrada | Rota | Grava em | Ativa em produção? |
| --- | --- | --- | --- |
| Simulador público (`simulador.js`) | `POST /api/public/simulador` (`server.js:184`) → `simulatorService.submit` (`simulator-service.js:622`) | tabela `leads`, `source='simulador'` | **Sim** |
| Formulários do portal (`brand.js`, `gotex-diagnostico.js`) | `POST /api/leads` (`server.js:167`) | tabela `leads` | Não (só com `portal` ou `diagnostico`) |
| Diagnóstico energético (`portico-diagnostico.js`) | `POST /api/public/diagnostics` (`server.js:192`) | **outra tabela**, `campaign_diagnostics` | Não (só com `diagnostico`) |

**O ponto exato onde o lead é criado.** As duas primeiras entradas passam pela mesma função:

- `leads-service.js:46`, função `create(...)`
- `leads-service.js:57`, o `INSERT INTO leads ...`
- `leads-service.js:58`, `return {id,protocol};`, onde o lead **já está gravado**

É aqui que entra a notificação: um ponto só, que cobre o simulador e os formulários do portal. O diagnóstico, se um dia for ligado, precisa de uma chamada igual em `diagnostic-service.js:257` (apenas quando `duplicate:false`).

**A app sabe a região do lead?** **Sim, no simulador.** O lead grava `state` (`SC` ou `MG`) e `region` (o nome da praça, como "Sul de Minas"). Vêm da cidade escolhida (`validateSimulatorInput`, `simulator-service.js:333-371`), e a cidade tem de pertencer à praça. Nos formulários do portal, `state` é opcional e pode chegar vazio ou ser outra UF. Regra proposta:

- `state === 'MG'` → (35) 9 8409-2508
- `state === 'SC'` → (48) 9 9160-1152
- vazio ou outra UF → **os dois números**, para nenhum lead se perder

Estes números já estão na configuração como `SIMULADOR_MG_WHATSAPP=35984092508` e `SIMULADOR_SC_WHATSAPP=48991601152` (os do botão "Quero meu orçamento"). A notificação pode reaproveitá-los como padrão, sem os repetir.

## 2. Opções por canal

O Node 24 já tem `fetch`, por isso todas as opções baseadas em API HTTP (Resend, Meta, CallMeBot, Z-API, Twilio) **não acrescentam nenhuma dependência**. Só o SMTP do Gmail obriga a acrescentar uma (nodemailer).

### Email

| | **A. Resend (recomendado)** | **B. SMTP do Gmail com senha de app** |
| --- | --- | --- |
| Custo | Grátis até 3.000 emails/mês (100/dia). Sobra muito. | Grátis (limite de ~500/dia numa conta comum). |
| Fiabilidade | Alta: serviço transacional, painel com log de cada envio. Com domínio verificado (SPF/DKIM), não cai no spam. | Boa, mas o Google pode bloquear o acesso se achar a atividade estranha, e a senha de app deixa de valer se o 2FA for desativado ou a senha da conta mudar. |
| Código | Um `fetch` POST para `https://api.resend.com/emails`. Zero dependências. | Precisa do **nodemailer**, a primeira dependência npm do projeto. O deploy (`atualizar.sh`, `gerar-pacote.js`) não instala pacotes, por isso teria de mudar também. Escrever SMTP+TLS à mão não compensa. |
| O que o dono cria | Conta em resend.com, domínio `painelsolarbr.com.br` verificado (3 ou 4 registos TXT/CNAME no Registro.br) e uma API key. | Uma conta Gmail com verificação em 2 passos e uma "senha de app" (Conta Google → Segurança → Senhas de app). |

**Recomendação:** Resend, porque encaixa na regra "sem dependências" do projeto e o envio fica registado. O Gmail só vale a pena se o dono não quiser mexer no DNS.

### WhatsApp

Nota importante: os números que vão **receber** são os números comerciais que os clientes já usam no botão do simulador. Por isso, qualquer solução que "pendure" o envio no WhatsApp desses números põe em risco o canal de vendas.

| | **A. WhatsApp Cloud API (Meta, oficial), recomendado para durar** | **B. CallMeBot (grátis), recomendado para começar já** | **C. Z-API ou Twilio (pagos)** |
| --- | --- | --- | --- |
| Custo | Mensagem de *template* "utility" iniciada pela empresa: cerca de US$ 0,008 por mensagem no Brasil (estimativa; confirmar na tabela da Meta). Com 100 leads/mês, menos de R$ 5. | Grátis. | **Z-API:** cerca de R$ 100/mês por instância. **Twilio:** taxa da Meta + ~US$ 0,005 por mensagem, e é preciso registar o remetente igual à Meta. |
| Fiabilidade | Alta, com SLA da Meta. Entrega confirmada por webhook, se quiser. | Baixa a média: serviço de uma pessoa, sem SLA, com limite de mensagens por minuto e fora do ar de vez em quando. | Twilio: alta (oficial, por cima da Cloud API). Z-API: média. |
| Riscos | Burocracia: Meta Business, número próprio e template aprovado. O token tem de ser permanente (System User), senão expira. | **API não oficial.** Os dados do lead (nome e telefone do cliente) passam por um terceiro sem contrato, o que é um ponto fraco em LGPD. Se o serviço cair, ninguém avisa. O número que poderia ser bloqueado é o do CallMeBot, não o do dono. | **Z-API não é oficial:** liga o WhatsApp por QR code (emula o WhatsApp Web). **Risco real de bloqueio do número**, e se o número ligado for o comercial, perde-se o canal de vendas. Twilio é oficial e sem esse risco, mas sai mais caro e dá o mesmo trabalho de aprovação que a Meta direta. |
| O que o dono cria | 1) Conta Meta Business (business.facebook.com). 2) App em developers.facebook.com com o produto WhatsApp. 3) **Um número novo** (um chip só para isto), que deixa de poder ser usado no app WhatsApp. 4) Um template "utility", ex.: `novo_lead` com o texto "Novo lead {{1}}: {{2}}, {{3}}, {{4}}. Protocolo {{5}}.", aprovado em minutos ou horas. 5) Um System User com token permanente. Verificar a empresa é recomendado. | Em **cada um** dos dois telemóveis: guardar o contacto do CallMeBot e enviar-lhe a mensagem de ativação. Recebe-se uma `apikey` por número. Uns 5 minutos. | Z-API: conta, instância e QR code. Twilio: conta, *WhatsApp sender* (passa pela Meta) e template. |

**Recomendação:**
- **Fase 1 (hoje):** CallMeBot nos dois números, porque é grátis, fica pronto em minutos e o pior que acontece é uma notificação não chegar. O email serve de rede de segurança.
- **Fase 2:** Cloud API oficial da Meta, quando o volume ou a seriedade o justificarem. O código fica igual por fora: muda o "transporte" e as variáveis.
- **Evitar a Z-API**, sobretudo ligada aos números comerciais (35) 9 8409-2508 e (48) 9 9160-1152.

## 3. Regras de segurança da implementação

1. **Gravar primeiro e notificar depois.** A chamada entra *depois* do `INSERT` (`leads-service.js:57`) e **sem `await`**: `setImmediate(() => notifyNewLead(lead).catch(logError))`. A resposta ao cliente sai logo e não espera pelo Resend nem pelo WhatsApp.
2. **Uma falha na notificação nunca vira erro do lead.** Cada canal fica no seu `try/catch` próprio (um WhatsApp em baixo não impede o email). Cada `fetch` leva `signal: AbortSignal.timeout(8000)`. Os erros vão só para o log (`journalctl -u solarpro`), sem dados pessoais além do protocolo.
3. **Canal sem chave fica desligado.** Se as variáveis estiverem vazias, a função não faz nada: em desenvolvimento e nos testes não sai nada para fora.
4. **Chaves só em variáveis de ambiente**, em `/etc/solarpro/solarpro.env` (root:solarpro, 640). No Git ficam apenas os nomes, vazios, em `.env.example` e `deploy/producao.env.example`.
5. **Conteúdo mínimo:** protocolo, nome, telefone, cidade/praça, serviço e um link para o painel (`PUBLIC_URL/app`). As notas completas da simulação ficam no painel e não vão por email nem por WhatsApp.
6. Limite conhecido: "dispara e esquece". Se o servidor reiniciar no segundo exato entre gravar e enviar, perde-se essa notificação, mas o lead continua no painel, que já mostra o contador de leads `NEW`. Se isto passar a importar, junta-se uma coluna `notified_at` e um reenvio no arranque. Hoje não vale a pena.

Um teste em `tests/` (servidor com um `fetch` falso que falha ou demora) confirma as duas garantias: o lead fica gravado e a resposta não espera.

## 4. Variáveis de ambiente, contas e prazo

### Variáveis (nomes propostos)

```ini
# ---- Notificação de lead novo ----
# Email (Resend). Vazio = desligado.
NOTIFICACAO_EMAIL_PARA=            # um ou mais emails, separados por vírgula
NOTIFICACAO_EMAIL_DE=leads@painelsolarbr.com.br
RESEND_API_KEY=
# (alternativa Gmail: SMTP_USUARIO= e SMTP_SENHA_APP=, com nodemailer)

# WhatsApp: destino por praça. Vazio = usa SIMULADOR_SC_WHATSAPP / SIMULADOR_MG_WHATSAPP.
NOTIFICACAO_WHATSAPP_SC=
NOTIFICACAO_WHATSAPP_MG=
# Fase 1, CallMeBot: uma apikey por número de destino.
CALLMEBOT_APIKEY_SC=
CALLMEBOT_APIKEY_MG=
# Fase 2, Cloud API da Meta (substitui o CallMeBot quando estiver preenchida).
WHATSAPP_CLOUD_TOKEN=
WHATSAPP_CLOUD_PHONE_NUMBER_ID=
WHATSAPP_CLOUD_TEMPLATE=novo_lead
WHATSAPP_CLOUD_TEMPLATE_IDIOMA=pt_BR
```

### Contas que o dono tem de criar

| Canal | Conta | Tempo do dono |
| --- | --- | --- |
| Email (Resend) | resend.com + 3 ou 4 registos DNS no Registro.br | 20 a 30 min, mais a propagação do DNS (minutos a algumas horas) |
| Email (Gmail, alternativa) | Gmail com 2FA + senha de app | 10 min |
| WhatsApp fase 1 | Ativar o CallMeBot em cada um dos 2 telemóveis | 5 min |
| WhatsApp fase 2 | Meta Business, app, chip novo, template e token permanente | 1 a 2 h de trabalho, mais 1 a 5 dias de aprovações |

### Tempo de implementação (do nosso lado)

| Pacote | Estimativa |
| --- | --- |
| `lead-notifier.js` (uma função, sem dependências) + ligação em `leads-service.js:58` + Resend + CallMeBot + roteamento SC/MG + teste + variáveis no `.env.example`, no `producao.env.example` e no `deploy/README.md` | **3 a 4 horas** |
| Cloud API da Meta (troca de transporte, depois de o dono ter o template aprovado) | +1 a 2 horas |
| Gmail/nodemailer em vez do Resend (inclui adaptar o deploy para instalar pacotes) | +1 a 2 horas |
| Ligar também o diagnóstico (`diagnostic-service.js:257`), se for ativado | +30 min |

Caminho mais curto até o dono receber avisos: **Resend + CallMeBot**, num dia de trabalho, contando com a propagação do DNS.
