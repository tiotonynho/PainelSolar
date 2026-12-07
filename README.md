# SolarPro - MVP de orçamentos fotovoltaicos

Protótipo web baseado no modelo de proposta da Pórtico Solar Energy.

## Supplier ingestion

The platform includes a controlled supplier CSV pipeline with staging, validation, normalization, dry-run, diff, explicit publish, rollback and price history. No real supplier integration or fictitious commercial data is enabled by default.

## Como executar

Use Node.js 24 ou superior. A plataforma agora exige o servidor para autenticar as contas. Abra o endereço HTTP exibido no terminal, em vez do arquivo HTML.

```powershell
node server.js
```

Depois acesse `http://127.0.0.1:8080`. No primeiro acesso, crie a conta administradora com nome, e-mail e senha de pelo menos 10 caracteres. Não há dependências npm para instalar.

### Rotas públicas

- `/` — portal Painel Solar, com a escolha entre Pórtico Solar e GoTex
- `/portico-solar` — página da Pórtico Solar e formulário de orçamento
- `/gotex` — página da GoTex e formulário de atendimento técnico
- `/gotex/diagnostico` — diagnóstico técnico público da GoTex
- `/portico/diagnostico` — diagnóstico energético público
- `/simular` — simulador público de orçamento solar da Pórtico (link da bio do Instagram)
- `/cliente.html#TOKEN` — proposta e contrato compartilhados com o cliente
- `/privacidade` — política de privacidade do portal
- `/app` — área interna comercial

O schema inicial do Supplier Hub é aplicado automaticamente pelo servidor por meio das migrations em `migrations/`. Para criar os fornecedores, equipamentos e kits fictícios de desenvolvimento, execute `node catalog-seed.js`. O seed não cria preços ou ofertas comerciais.

## Simulador público (`/simular`)

Página mobile-first, sem login, pensada para o link da bio do Instagram da Pórtico Solar Energy (Florianópolis, Biguaçu e Palhoça/SC). O visitante informa nome, WhatsApp, cidade, valor médio da conta **ou** consumo médio em kWh, tipo de telhado e, opcionalmente, interesse em bateria/antiapagão. Antes de enviar, precisa aceitar o aviso de privacidade (LGPD).

Ao enviar, o servidor (`POST /api/public/simulador`, em `simulator-service.js`):

1. valida os campos (WhatsApp com DDD, cidade da lista ou "Outra cidade", consumo entre 80 e 20.000 kWh/mês, tipo de ligação opcional ("Não sei" usa bifásica), consentimento obrigatório e campo-armadilha contra robôs);
2. aplica limite por IP (padrão: 8 simulações a cada 15 minutos; acima disso responde 429);
3. converte a conta em kWh dividindo pela tarifa configurada e dimensiona com o `SolarSizingEngine`;
4. calcula a faixa de preço com o `PricingEngine` (modo LEGACY, sem imposto sobre o kit) para o custo de kit mínimo e máximo por Wp e acrescenta o imposto por dentro do preço final, com a mesma fórmula do `PricingEngine` para a base `CUSTOMER_PRICE`: imposto = base × t / (1 − t), ou seja, preço = base / (1 − t);
5. calcula a economia descontando o Fio B (Lei 14.300): da energia compensada, a parcela simultânea (geração × simultaneidade) não paga Fio B; o restante, injetado na rede e compensado, paga Fio B × percentual do ano;
6. grava um lead da Pórtico com origem `simulador`, que aparece em **Leads** no painel da equipe com o resumo da simulação e link direto para o WhatsApp do cliente;
7. devolve potência (kWp), módulos, geração mensal, economia mensal e anual, retorno simples em faixa, faixa de investimento e o link `wa.me` com a mensagem pré-preenchida.

O resultado é sempre uma estimativa. A página informa que o orçamento final depende de visita técnica. Bateria/antiapagão não entra no preço: o interesse é registrado no lead e o armazenamento é orçado na visita.

### Premissas e configuração

Os padrões ficam em `SIMULATOR_DEFAULTS`, em `pricing-config.js`. Os valores técnicos e as taxas repetem os padrões do formulário comercial (`index.html`):

| Parâmetro | Padrão | Origem |
| --- | --- | --- |
| Tarifa (R$/kWh) | 1,15 | campo Tarifa do formulário comercial |
| HSP (h/dia) | 5,1675 | média do perfil mensal do `SolarSizingEngine` |
| Performance ratio | 0,74 | formulário comercial |
| Módulo | 550 W | formulário comercial |
| Ligação | informada pelo cliente; "Não sei" = bifásica | disponibilidade 30/50/100 kWh da tabela do `SolarSizingEngine` |
| Lucro / instalação / engenharia | 49% / 23,08% / 12% sobre o kit | formulário comercial (modo LEGACY) |
| Impostos | 0%, por dentro do preço final | `SIMULADOR_IMPOSTO_PCT`, só no simulador |
| Fio B cobrado no ano | 60% | Lei 14.300/2022, art. 27 (transição: 15% 2023, 30% 2024, 45% 2025, 60% 2026, 75% 2027, 90% 2028) |
| Fio B da Celesc (R$/kWh) | **sem padrão** | resolução homologatória ANEEL vigente da Celesc; enquanto vazio, a economia não desconta o Fio B |
| Simultaneidade | 30% | premissa residencial usual, configurável |
| Custo do kit (só equipamentos) por Wp (mín./máx.) | **sem padrão** | precisa ser configurado |

Enquanto o custo do kit por Wp não for configurado, o simulador mostra dimensionamento e economia, mas não exibe faixa de preço nem payback: a página informa que a faixa será enviada pelo WhatsApp. Não há preço inventado.

Variáveis de ambiente (veja `.env.example`):

- `SIMULADOR_WHATSAPP` — número que recebe as mensagens, com DDD (ex.: `48999990000`; o `55` é adicionado se faltar). Vazio: o botão do WhatsApp fica oculto e a página diz que a equipe vai chamar o cliente.
- `SIMULADOR_TARIFA_KWH` — tarifa usada na conversão e na economia (padrão 1,15).
- `SIMULADOR_KIT_CUSTO_WP_MIN` e `SIMULADOR_KIT_CUSTO_WP_MAX` — custo do kit (só equipamentos) por Wp, em R$/Wp, para os extremos da faixa. Não inclua lucro, instalação, engenharia nem impostos: o motor de precificação soma esses itens. Configure os dois juntos.
- `SIMULADOR_IMPOSTO_PCT` — imposto em % aplicado só no simulador (padrão 0), por dentro do preço final: preço = base / (1 − imposto). Não altera a taxa do formulário comercial nem das propostas internas.
- `SIMULADOR_FIO_B_PCT` — percentual do Fio B cobrado no ano, pela transição da Lei 14.300 (padrão 60, de 2026). Atualize a cada ano.
- `SIMULADOR_FIO_B_KWH` — componente TUSD Fio B da Celesc em R$/kWh. Sem padrão. Enquanto vazio, a economia não desconta o Fio B e a página avisa isso.
- `SIMULADOR_SIMULTANEIDADE_PCT` — parte da geração consumida na hora, que não paga Fio B (padrão 30, residencial).
- `SIMULADOR_LIMITE_POR_IP` — simulações por IP a cada 15 minutos (padrão 8).

O servidor não lê `.env` sozinho. Copie `.env.example` para `.env`, preencha e rode:

```powershell
node --env-file-if-exists=.env server.js
```

Depois acesse `http://127.0.0.1:8080/simular`. Atrás de proxy, o limite por IP enxerga o IP do proxy; nesse caso, ajuste o limite ou aplique a limitação também no proxy.

## Contas e equipe

- O administrador cadastra vendedores e outros administradores pelo menu **Equipe**, informando uma senha provisória. Compartilhe as credenciais diretamente com a pessoa; a plataforma não envia e-mails.
- A primeira entrada exige a troca da senha provisória.
- Vendedores acessam apenas seus clientes, propostas compartilhadas e contratos. O administrador acessa todos os registros e gerencia as contas.
- A opção **Manter conectado** dura 30 dias. Sem ela, a sessão tem limite de 8 horas e usa cookie de sessão do navegador.
- **Minha conta** permite trocar a senha e sair. A troca de senha encerra as demais sessões. Administradores podem redefinir senhas provisórias e desativar acessos na área Equipe.
- Não há recuperação automática por e-mail. Mantenha uma segunda conta administradora para recuperação operacional.
- As senhas usam scrypt com salt individual. Os tokens de sessão são armazenados como hash no SQLite e os cookies são HttpOnly e SameSite=Strict.
- A configuração da primeira conta só é permitida por uma conexão local e com `PUBLIC_URL` ainda não definido. Configure a conta antes de publicar.
- A migração preserva o banco existente: os registros anteriores ficam vinculados à primeira conta administradora. A chave antiga em `.data/admin-key.txt` e a variável `SOLARPRO_ADMIN_PASSWORD` deixam de autenticar usuários.

Na proposta gerada, clique em **Salvar orçamento** para guardar os dados no servidor. Gerar o link do cliente também salva o orçamento. Em **Clientes**, cada cliente reúne seus orçamentos, com opções para visualizar, editar e imprimir novamente o documento completo.

Orçamentos sem aceite podem ser editados e salvos com o mesmo código e link; o servidor mantém o histórico e verifica alterações simultâneas. Orçamentos aceitos ou assinados são preservados: **Criar nova versão** carrega os dados no formulário e salva outro orçamento, com novo código e vínculo com o anterior. A visualização de um orçamento salvo utiliza seus valores registrados, sem recalcular a proposta.

## O que está implementado

- Cadastro do cliente e da unidade consumidora
- Histórico de consumo de 12 meses
- Dimensionamento automático de potência e módulos
- Estimativa de geração mensal e anual
- Formação de preço baseada no modelo Excel
- PricingEngine com modo LEGACY compatível, cálculo em centavos e breakdown interno
- CommercialConfig versionada para propostas STANDARD, com snapshot de preço e repricing administrativo explícito
- Economia e payback simples
- Proposta comercial responsiva
- Impressão ou exportação para PDF pelo navegador

## Equipamentos e sistemas híbridos

Na etapa Sistema, escolha on-grid ou híbrido e informe marca, modelo, potência e quantidade de inversores. As marcas possuem sugestões e também aceitam digitação livre; os modelos são informados pelo código do fabricante, sem catálogo ou consulta automática de especificações. Informe a potência e a área do módulo conforme sua ficha técnica.

O sistema híbrido habilita marca, modelo, capacidade e quantidade de baterias, profundidade de descarga, carga média de backup e custo adicional instalado. Esse custo é somado ao investimento após as margens do kit. A autonomia teórica é calculada pela energia utilizável dividida pela carga média, sem perdas. A compatibilidade elétrica e o circuito de backup precisam de validação técnica.

A proposta inclui uma página de equipamentos e premissas. A economia é limitada ao consumo compensável informado; o armazenamento não aumenta a geração nem a economia calculada. Os campos obrigatórios são validados por etapa.

## Contratos, aceite e assinatura

1. Gere uma proposta com os equipamentos preenchidos.
2. A sessão iniciada com e-mail e senha já autoriza o uso de Contratos, sem outra chave.
3. Na proposta, clique em **Gerar link do cliente** e compartilhe o endereço. O prazo para aceite é de 3 dias.
4. O cliente acessa o link, confere a proposta e registra o aceite com nome, CPF/CNPJ e e-mail.
5. No menu Contratos, atualize a lista e abra o registro aceito. Confira os dados da contratada, instalação, pagamento, prazo, testemunhas e, no híbrido, circuitos de backup.
6. Prepare e revise a minuta. Clique em **Publicar versão para assinatura**.
7. O cliente acessa novamente o mesmo link, lê o contrato completo e confirma a assinatura eletrônica simples. As versões assinadas ficam bloqueadas para edição.
8. O contrato e o registro da assinatura podem ser impressos ou salvos como PDF.

O texto foi adaptado do PDF fornecido, com campos variáveis e anexo da proposta. Cláusulas e referências normativas do modelo original foram preservadas, sem revisão jurídica. Financiamento, ampliação e isenção de troca de medidor não são assumidos para novos projetos. As condições comerciais podem ser revisadas no texto antes de publicar; o anexo conserva as condições da proposta aceita.

Esta versão registra **assinatura do cliente por link com identidade autodeclarada**. Não verifica a titularidade do e-mail, não usa SMS, certificado digital ou provedor de assinatura, e não coleta eletronicamente assinaturas da contratada e testemunhas. Não há envio automático de mensagens: o operador compartilha o link.

O registro inclui data do servidor, IP da conexão, navegador, histórico de versões e SHA-256 do texto assinado, incluindo o anexo. O hash ajuda a conferir a integridade; os registros não constituem certificação externa. O IP registrado é o da conexão ao servidor e pode ser o do proxy.

Os orçamentos salvos, propostas compartilhadas e contratos ficam no SQLite em `.data/contracts.sqlite`. A pasta `.data` está fora do Git e não é servida por HTTP. Faça backup dessa pasta com o servidor parado. Alterações em edição precisam ser geradas e salvas para permanecerem disponíveis após recarregar a plataforma.

### Disponibilizar links aos clientes

Os links locais só funcionam no computador que executa o servidor. Para acesso externo, hospede o servidor em um endereço HTTPS e configure `PUBLIC_URL` com essa origem, depois de criar a conta administradora localmente. Defina também `HOST` e `PORT` conforme a hospedagem e mantenha o banco em disco persistente. O servidor escuta apenas `127.0.0.1` por padrão. Com `PUBLIC_URL=https://...`, o cookie usa Secure.

Exemplo de configuração no PowerShell, após providenciar a hospedagem:

```powershell
$env:PUBLIC_URL = 'https://seu-dominio.example'
$env:HOST = '0.0.0.0'
$env:PORT = '8080'
node server.js
```

A publicação e a contratação de serviços externos não foram realizadas.

### Verificação

```powershell
node --test tests/*.test.js
```

Os testes verificam preenchimento do modelo, sistemas híbridos, autenticação, aceite, concorrência, revisão, bloqueio de assinatura desatualizada, imutabilidade após assinatura e persistência após reiniciar. `tests/simulator.test.js` cobre o cálculo do simulador público (conversão da conta, dimensionamento, faixa de preço, validação, mensagem do WhatsApp) e a rota que grava o lead com origem `simulador`, incluindo o limite por IP.
