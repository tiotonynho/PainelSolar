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

Página mobile-first, sem login, pensada para o link da bio do Instagram da Pórtico Solar Energy. Atende duas praças: **Grande Florianópolis (SC)** e **Sul de Minas (MG)**, Alfenas e região. O visitante escolhe a região e a cidade, informa nome, WhatsApp, valor médio da conta **ou** consumo médio em kWh, tipo de telhado e, opcionalmente, interesse em bateria/antiapagão e **carro elétrico** (veja "Carro elétrico"). Antes de enviar, precisa aceitar o aviso de privacidade (LGPD).

Ao enviar, o servidor (`POST /api/public/simulador`, em `simulator-service.js`):

1. valida os campos (WhatsApp com DDD, cidade da lista da região ou "Outra cidade" com a região escolhida, consumo entre 80 e 20.000 kWh/mês, tipo de ligação opcional ("Não sei" usa bifásica), consentimento obrigatório e campo-armadilha contra robôs);
2. aplica limite por IP (padrão: 8 simulações a cada 15 minutos; acima disso responde 429);
3. identifica a praça e a distribuidora da cidade, converte a conta em kWh pela tarifa dessa distribuidora e dimensiona com o `SolarSizingEngine`, usando a irradiação da praça;
4. calcula a faixa de preço com o `PricingEngine` (modo LEGACY, sem imposto sobre o kit) para o custo de kit mínimo e máximo por Wp da praça e acrescenta o imposto da praça por dentro do preço final, com a mesma fórmula do `PricingEngine` para a base `CUSTOMER_PRICE`: imposto = base × t / (1 − t), ou seja, preço = base / (1 − t);
5. calcula a economia descontando o Fio B (Lei 14.300) da distribuidora: da energia compensada, a parcela simultânea (geração × simultaneidade) não paga Fio B; o restante, injetado na rede e compensado, paga o Fio B por kWh (veja "Distribuidoras e Fio B" abaixo);
6. grava um lead da Pórtico com origem `simulador`, cidade, UF, carro elétrico (quantidade e km/mês, colunas `ev_count` e `ev_km_month`), praça (coluna `region`, por exemplo "Sul de Minas") e empresa responsável (GoTex IT Ltda em SC, Pórtico Solar Energy em MG; veja "Empresa responsável por praça"), que aparece em **Leads** no painel da equipe com o resumo da simulação e link direto para o WhatsApp do cliente;
7. devolve potência (kWp), módulos, geração mensal, economia mensal e anual, retorno simples em faixa, faixa de investimento e o link `wa.me` para o WhatsApp **da praça**, com a mensagem pré-preenchida.

O resultado é sempre uma estimativa. A página informa que o orçamento final depende de visita técnica. Bateria/antiapagão não entra no preço: o interesse é registrado no lead e o armazenamento é orçado na visita.

### Carro elétrico

Opção recolhida no passo "Seu consumo": **"Quero incluir carro elétrico (atual ou futuro)"**. Ao marcar, o cliente escolhe de 1 a 3 veículos e os km rodados por mês de cada um (padrão 1.000 km, cerca de 33 km por dia). Em "Avançado" pode informar o consumo do carro em kWh/100 km. Só existe no simulador público.

**Cálculo.** Energia de cada veículo, na tomada = km/mês × kWh/100 km ÷ 100 × (1 + perdas de recarga). Exemplo do padrão: 1.000 km × 16 ÷ 100 × 1,10 = **176 kWh/mês**. Essa energia é somada ao consumo da casa (vindo da conta ou dos kWh informados) e o sistema é dimensionado para o total. O resultado mostra, lado a lado, o **sistema só da casa** e o **sistema com o(s) carro(s)** (kWp, módulos e faixa de preço), e o bloco de combustível:

- **Gasolina que deixa de comprar** = km/mês ÷ km/L do carro a combustão × preço do litro da praça;
- **Recarga com energia solar** = quanto a conta de energia, já com o sistema maior, fica acima da conta com o sistema só da casa. Na prática é o Fio B da energia do carro (recarga à noite: a energia é injetada de dia e compensada). Para referência, a página mostra quanto a recarga somaria na conta **sem** solar;
- **Economia com combustível** = gasolina − recarga com solar; e o acréscimo de investimento (diferença entre as faixas) dividido por essa economia anual dá o retorno do acréscimo.

O sistema e a economia principais (métricas do topo, payback) passam a ser os do sistema com o carro. A página deixa claro que é estimativa.

| Parâmetro | Padrão | Fonte / variável |
| --- | --- | --- |
| km por mês, por veículo | 1.000 | uso médio de carro particular; `SIMULADOR_VE_KM_MES` |
| Consumo do carro elétrico | 16 kWh/100 km | faixa típica de compactos e médios: 13 a 20 kWh/100 km. No [PBEV](https://www.gov.br/inmetro/pt-br/assuntos/avaliacao-da-conformidade/programa-brasileiro-de-etiquetagem/tabelas-de-eficiencia-energetica/veiculos-automotivos-pbe-veicular) (Inmetro/Conpet) o consumo vem em MJ/km: 16 kWh/100 km = 0,576 MJ/km (1 kWh = 3,6 MJ). O padrão fica na parte de cima da faixa para cobrir o uso real (ar-condicionado, estrada). `SIMULADOR_VE_CONSUMO_KWH_100KM`; o cliente pode informar de 8 a 40 |
| Perdas de recarga | 10% | carregador e bateria em recarga AC residencial; `SIMULADOR_VE_PERDAS_RECARGA_PCT` (use 0 se o consumo já for medido na tomada) |
| Carro a combustão | 11 km/L, gasolina | compacto/médio em uso real misto, um pouco abaixo do etiquetado no PBEV; `SIMULADOR_VE_KM_POR_LITRO` |
| Gasolina comum, SC | R$ 6,31/L | ANP, [Levantamento de Preços de Combustíveis](https://www.gov.br/anp/pt-br/assuntos/precos-e-defesa-da-concorrencia/precos/levantamento-de-precos-de-combustiveis-ultimas-semanas-pesquisadas), média de SC, semana de 29/11 a 05/12/2026 (154 postos); `SIMULADOR_SC_GASOLINA_LITRO` e `SIMULADOR_SC_GASOLINA_DATA` |
| Gasolina comum, MG | R$ 6,37/L | ANP, mesma pesquisa, média de MG (475 postos); `SIMULADOR_MG_GASOLINA_LITRO` e `SIMULADOR_MG_GASOLINA_DATA` |

Os preços foram conferidos em 09/12/2026 na planilha oficial da ANP `resumo_semanal_lpc_2026_11_29-2026_12_05.xlsx`, aba ESTADOS, produto GASOLINA COMUM, preço médio de revenda (link "Levantamento de Preços de Combustíveis – últimas semanas pesquisadas" no portal da ANP). A ANP publica uma nova semana toda semana: atualize com frequência. Ao trocar o preço, informe a data (`_GASOLINA_DATA`) e a fonte (`_GASOLINA_FONTE`, por exemplo "ANP, média de SC"). Um preço igual ao padrão mantém a fonte ANP; outro preço sem fonte aparece como "valor configurado". `SIMULADOR_GASOLINA_LITRO` (e `_DATA`, `_FONTE` sem praça) vale para as duas praças. Limites: 1 a 3 veículos, até 10.000 km/mês cada, e o consumo total (casa + carros) segue o limite de 20.000 kWh/mês.

**Leads.** O lead grava a quantidade de veículos (`ev_count`) e a soma dos km/mês (`ev_km_month`); o serviço fica "Simulador solar + carro elétrico" e as notas trazem o detalhe (km de cada carro, kWh/mês, sistema só da casa e gasolina evitada). No painel, **Leads** mostra a etiqueta "⚡ Carro elétrico" na lista, o campo "Carro elétrico" no detalhe e um filtro "Incluiu carro elétrico" (`GET /api/admin/leads?ev=1`). É um bom sinal de interesse.

### Praças e cidades

As praças ficam em `SIMULATOR_REGIONS`, em `pricing-config.js`. Cada cidade aponta para a distribuidora que a atende. A distribuidora de cada cidade foi conferida na relação de empreendimentos de geração distribuída da ANEEL (dados abertos, dez/2026).

| Praça | Cidades (lista padrão) | Distribuidora | Irradiação (HSP) |
| --- | --- | --- | --- |
| SC: Grande Florianópolis | Florianópolis, São José, Biguaçu, Palhoça | Celesc | 4,47 h/dia: CRESESB SunData, Florianópolis, plano inclinado 22° N |
| MG: Sul de Minas | Alfenas, Alterosa, Areado, Campo do Meio, Campos Gerais, Carmo do Rio Claro, Divisa Nova, Fama, Machado, Paraguaçu, Poço Fundo, Serrania, Três Pontas, Varginha | Cemig | 5,17 h/dia: CRESESB SunData, Alfenas, plano inclinado 21° N |

- A irradiação vem do CRESESB SunData (Atlas Brasileiro de Energia Solar, 2ª edição, 2017), no plano inclinado de maior média anual, com o perfil dos 12 meses. É uma por praça: todas as cidades de MG usam Alfenas, e as de SC usam Florianópolis. O perfil mensal que já existia no `SolarSizingEngine` (média 5,1675) é exatamente o de Alfenas; antes desta mudança, as simulações de SC usavam esse valor.
- Na área rural de Biguaçu (e em pequenas partes de Palhoça e São José), parte dos clientes é atendida pela cooperativa **CEREJ**, e não pela Celesc. O simulador usa a Celesc para essas cidades; a diferença aparece na visita técnica.
- Poços de Caldas (cerca de 70 km de Alfenas) é atendida pela **DMED**, e não pela Cemig. A DMED já está cadastrada; para incluir a cidade, use `SIMULADOR_MG_CIDADES` (exemplo abaixo).
- "Outra cidade" usa a distribuidora padrão da região escolhida (Celesc em SC, Cemig em MG) e fica marcada como fora da lista no lead.

Para trocar a lista sem mexer no código, use `SIMULADOR_SC_CIDADES` ou `SIMULADOR_MG_CIDADES`, separando as cidades por vírgula. A cidade usa a distribuidora padrão da praça, a não ser que venha com `=DISTRIBUIDORA`:

```text
SIMULADOR_MG_CIDADES=Alfenas, Machado, Três Pontas, Varginha, Poços de Caldas=DMED
```

A mesma cidade não pode estar nas duas praças.

### Avaliações do Google

Abaixo do formulário (e, depois de simular, logo abaixo do resultado) a página mostra o bloco **"O que nossos clientes dizem no Google"**: a nota média com estrelas e o total ("4,9 de 5, 16 avaliações no Google"), até 6 avaliações com texto, das mais recentes para as mais antigas (nome abreviado, estrelas e mês/ano), e o link "Ver todas no Google". No celular os cartões rolam para o lado e textos longos ficam recolhidos com "Ler mais".

- **Sem Google ao vivo.** Nem o navegador nem o servidor consultam o Google, e não há chave de API. Os textos ficam num arquivo JSON **fora do repositório**, lido pelo servidor (`reviews-service.js`), guardado em memória e relido quando o arquivo muda. Caminho: `SIMULADOR_AVALIACOES_ARQUIVO` (padrão `/var/lib/solarpro/avaliacoes.json`). A página busca `GET /api/public/simulador/avaliacoes?praca=SC|MG`.
- **Por praça.** Em MG aparecem as avaliações de MG. Em SC, enquanto a praça SC não tiver avaliações com texto, aparecem as de MG com o rótulo "Avaliações da Pórtico Solar Energy em Alfenas (MG)", para não parecer que são de clientes de SC. Sem região escolhida, as de MG com o mesmo rótulo.
- **Sem arquivo, sem seção.** Arquivo ausente, JSON inválido, sem nenhuma avaliação com texto ou marcado com `"exemplo": true`: a rota responde 404 e a seção não aparece. O motivo vai para o log do serviço (`journalctl -u solarpro`).
- **Segurança.** O texto entra na página só como texto (`textContent`), nunca como HTML. Links aceitos só com `https` em domínios do Google. O nome é reduzido a primeiro nome e inicial do sobrenome ("Maria Aparecida Souza" vira "Maria S.").

Formato (modelo em `deploy/avaliacoes.example.json`):

```json
{
  "atualizado_em": "2026-12-10",
  "fonte": "Google (Perfil da Empresa)",
  "pracas": {
    "MG": {
      "empresa": "Pórtico Solar Energy (Alfenas, MG)",
      "nota_media": 4.9,
      "total": 16,
      "link_google": "https://maps.google.com/maps?cid=...",
      "link_avaliar": "https://search.google.com/local/writereview?placeid=...",
      "avaliacoes": [
        {"autor": "Carlos D.", "estrelas": 5, "data": "2023-11-20", "texto": "Texto copiado do Google"}
      ]
    },
    "SC": {"empresa": "...", "nota_media": null, "total": 0, "link_google": "...", "link_avaliar": "...", "avaliacoes": []}
  }
}
```

`nota_media` e `total` são os números que o Google mostra no perfil (atualize junto com os textos); `data` é `AAAA-MM-DD`; `estrelas` de 1 a 5. Avaliações sem texto ou com data ou nota inválida são ignoradas. `link_avaliar` fica guardado para uso futuro (pedir avaliação ao cliente) e não é exibido. Opcional: `"rotulo"` numa praça troca o texto do rótulo. Copie os textos como estão no Google, sem editar, e só de avaliações reais.

**Como atualizar** (no servidor, sem reiniciar):

```bash
nano /var/lib/solarpro/avaliacoes.json      # na primeira vez: cp /opt/solarpro/app/deploy/avaliacoes.example.json /var/lib/solarpro/avaliacoes.json
chown solarpro:solarpro /var/lib/solarpro/avaliacoes.json && chmod 640 /var/lib/solarpro/avaliacoes.json
node -e "JSON.parse(require('fs').readFileSync('/var/lib/solarpro/avaliacoes.json','utf8'))" && echo JSON ok
curl -s 'http://127.0.0.1:8080/api/public/simulador/avaliacoes?praca=MG' | head -c 300
```

Na primeira vez, apague a linha `"exemplo": true` do modelo e troque os textos de exemplo pelos reais; enquanto ela existir, nada aparece. O navegador pode guardar a resposta por até 5 minutos. Quando a unidade de SC tiver avaliações, preencha `pracas.SC` do mesmo jeito: a página passa a mostrar as de SC para quem escolher SC.

### Empresa responsável por praça

O dono tem duas empresas. Em SC, o simulador anuncia a marca **Pórtico Solar Energy**, mas quem atende e assina os contratos é a **GoTex IT Ltda**. Pelo Código de Defesa do Consumidor, o cliente sabe quem é o fornecedor desde o primeiro contato. A identificação fica em `company`, em cada praça de `SIMULATOR_REGIONS`:

| Praça | Identificação | Mensagem do WhatsApp |
| --- | --- | --- |
| SC | Pórtico Solar Energy, unidade SC, operada por GoTex IT Ltda, CNPJ 60.553.533/0001-22 | "Olá, Pórtico Solar, unidade SC (GoTex IT)!" |
| MG | Pórtico Solar Energy (sem CNPJ por enquanto) | "Olá, Pórtico Solar!" |

Onde aparece:

- **Rodapé do `/simular`**: cita as duas praças (montado pelo servidor, visível antes de qualquer interação). Ao escolher a região, o rodapé mostra só a identificação daquela praça.
- **Aviso de consentimento**: ao escolher a região, o texto passa a dizer qual empresa (razão social e CNPJ) vai usar os dados.
- **Resultado da simulação**: linha "Fornecedor: …".
- **Mensagem pronta do WhatsApp**: a saudação usa o nome de WhatsApp da praça.
- **`/privacidade`**: seção "Quem é o controlador dos dados", por praça (em SC, GoTex IT Ltda com o CNPJ).
- **Leads**: o simulador grava a empresa responsável (`responsible_company` e `responsible_cnpj`), que aparece em **Leads** no painel. O formulário público do portal não consegue preencher esses campos. Leads antigos ficam sem a informação.

O CNPJ é conferido pelos dígitos verificadores ao subir o servidor: um CNPJ inválido impede o início, para não publicar um número errado. Uma marca operada por outra empresa (razão social diferente da marca) exige CNPJ. O CNPJ da GoTex IT Ltda, 60.553.533/0001-22, confere.

Para trocar sem mexer no código, use `SIMULADOR_<PRAÇA>_EMPRESA_MARCA`, `_UNIDADE`, `_RAZAO_SOCIAL`, `_CNPJ` e `_NOME_WHATSAPP` (por exemplo, `SIMULADOR_MG_EMPRESA_CNPJ` quando a unidade de MG tiver CNPJ). Vazio mantém o padrão.

### Premissas e configuração

Os padrões gerais ficam em `SIMULATOR_DEFAULTS`, em `pricing-config.js`. Os valores técnicos e as taxas repetem os padrões do formulário comercial (`index.html`):

| Parâmetro | Padrão | Origem |
| --- | --- | --- |
| Tarifa com tributos (R$/kWh) | Celesc ≈ 0,8855 até 150 kWh e ≈ 0,9388 acima; Cemig ≈ 1,1487 | calculada com ICMS e PIS/COFINS; veja "Distribuidoras e Fio B" |
| Iluminação pública descontada da conta | 15% da conta, nas duas praças | `SIMULADOR_<PRAÇA>_ILUMINACAO_PUBLICA_PCT`; veja "Valor da conta e iluminação pública" |
| HSP (h/dia) | SC 4,47; MG 5,17 | CRESESB SunData, por praça |
| Performance ratio | 0,74 | formulário comercial |
| Módulo | 550 W | formulário comercial |
| Ligação | informada pelo cliente; "Não sei" = bifásica | disponibilidade 30/50/100 kWh da tabela do `SolarSizingEngine` |
| Lucro / instalação / engenharia | 49% / 23,08% / 12% sobre o kit | formulário comercial (modo LEGACY) |
| Impostos | 0%, por dentro do preço final | `SIMULADOR_IMPOSTO_PCT`, por praça, só no simulador |
| Simultaneidade | 30% | premissa residencial usual, configurável |
| Custo do kit (só equipamentos) por Wp (mín./máx.) | **sem padrão** | precisa ser configurado, geral ou por praça |

Enquanto o custo do kit por Wp de uma praça não for configurado, o simulador mostra dimensionamento e economia dessa praça, mas não exibe faixa de preço nem payback: a página informa que a faixa será enviada pelo WhatsApp. Não há preço inventado.

### Distribuidoras e Fio B

As distribuidoras ficam em `SIMULATOR_DISTRIBUTORS`, em `pricing-config.js`. Valores do B1 convencional residencial, sem tributos, da Resolução Homologatória (REH) vigente da ANEEL. Os números foram conferidos nas bases de dados abertos da ANEEL ["Tarifas homologadas das distribuidoras"](https://dadosabertos.aneel.gov.br/dataset/tarifas-distribuidoras-energia-eletrica) e ["Componentes tarifárias"](https://dadosabertos.aneel.gov.br/dataset/componentes-tarifarias), que reproduzem as tabelas das REH.

| | Celesc | Cemig | DMED (Poços de Caldas) |
| --- | --- | --- | --- |
| REH ANEEL | nº 3.602/2026 | nº 3.589, de 26/05/2026 | nº 4.369, de 19/11/2026 |
| Vigência | 22/08/2026 a 21/08/2027 | 28/05/2026 a 27/05/2027 | 22/11/2026 a 21/11/2027 |
| TUSD B1 (R$/MWh) | 414,04 | 593,08 | 483,76 |
| TE B1 (R$/MWh) | 345,71 | 310,21 | 220,12 |
| Tarifa sem tributos (R$/kWh) | 0,75975 | 0,90329 | 0,70388 |
| TUSD Fio B (R$/MWh) | 132,79 (32,07% da TUSD) | 268,19 (45,22% da TUSD) | 224,88 (46,49% da TUSD) |
| TUSD compensada no SCEE, GD II, 2026 | 80,76% | 72,87% | 72,11% |
| TUSD compensada no SCEE, GD II, 2027 (usada) | 75,95% | 66,08% | 65,14% |
| ICMS | 12% até 150 kWh, 17% acima | 18% | 18% |
| PIS + COFINS efetivo | 2,5% (varia por mês) | 4,10% (0,73% + 3,37%) | 4,10% (estimado, igual ao da Cemig) |
| Tarifa com tributos calculada (R$/kWh) | ≈ 0,8855 até 150 kWh; ≈ 0,9388 acima | ≈ 1,1487 | ≈ 0,8951 |
| Fio B com tributos (R$/kWh, calculado) | ≈ 0,123 | ≈ 0,256 | ≈ 0,214 |
| Próxima revisão | agosto de 2027 | maio de 2027 | novembro de 2027 |

**TUSD compensada.** A Tabela 4 da REH da Celesc traz o percentual da TUSD usado no faturamento da energia compensada no SCEE. Esse percentual é 1 − (transição da Lei 14.300 × TUSD Fio B ÷ TUSD), com transição de 60% em 2026 e 75% em 2027; a fórmula reproduz exatamente os valores da Celesc (80,76% e 75,95%). Para a Cemig e a DMED, a tabela equivalente da REH não pôde ser baixada (o site da ANEEL bloqueia o acesso automático); o percentual foi calculado pela mesma fórmula com o componente TUSD Fio B oficial. **Confira na tabela da REH quando tiver acesso ao PDF.** O padrão usa o valor de 2027, mais conservador e que cobre a maior parte do período de retorno. Esse percentual já incorpora a transição da lei, por isso não há percentual separado do Fio B.

**Tarifa com tributos.** Converte o valor da conta em kWh e calcula a economia. É calculada "por dentro", como na fatura, sem bandeira tarifária:

```text
tarifa com tributos = tarifa sem tributos ÷ (1 − PIS/COFINS) ÷ (1 − ICMS)
```

- **Cemig:** ICMS 18% (Decreto MG nº 48.456/2022), PIS 0,73% e COFINS 3,37% (PIS/COFINS 4,10%), tirados de uma fatura residencial B1 de Alfenas, set/2026. A fórmula reproduz a fatura: 0,92214 (tarifa com bandeira amarela) ÷ 0,959 ÷ 0,82 = 1,17264, igual ao preço unitário cobrado (1,17263918). A diferença 0,92214 − 0,90329 = 0,01885 é a bandeira amarela; sem bandeira, a tarifa da REH dá 0,90329 ÷ 0,959 ÷ 0,82 ≈ 1,1487 R$/kWh.
- **Celesc:** ICMS residencial em faixas (Lei estadual nº 10.297/1996, art. 19; RICMS/SC, art. 26): **12% nos primeiros 150 kWh** do mês (art. 19, III, "a") e **17% no restante** (art. 19, I). A fatura residencial confere as faixas: numa conta de 833 kWh, os primeiros 150 kWh saem a 0,869000 R$/kWh e os 683 restantes a 0,921245 R$/kWh. O simulador converte a conta em kWh e calcula a economia por faixa; os kWh compensados saem primeiro da faixa de 17%, que é a mais cara.
- **PIS/COFINS da Celesc** é efetivo e muda todo mês. Nas faturas conferidas foi 0,64% (PIS 0,11% + COFINS 0,53%, residencial) e 2,47% (PIS 0,44% + COFINS 2,03%, rural de dez/2026). O padrão é 2,5%, o mais alto visto. Ele dá a tarifa mais alta e, portanto, menos kWh estimados para uma mesma conta: é conservador para o tamanho do sistema e para a economia. A fórmula reproduz as duas faturas:
  - residencial com 0,64%: TE 0,34571 → 0,395383 (12%) e 0,419201 (17%); TUSD 0,41404 → 0,473531 e 0,502057; energia de 833 kWh = 150 × 0,868913 + 683 × 0,921257 = R$ 759,56, igual à fatura;
  - rural com ICMS 12% e 2,47%: 0,75975 → 0,885217, contra 0,885228 na fatura.
- Com o padrão de 2,5%: 0,75975 ÷ 0,975 ÷ 0,88 ≈ 0,8855 R$/kWh até 150 kWh e 0,75975 ÷ 0,975 ÷ 0,83 ≈ 0,9388 R$/kWh acima. A tarifa de referência mostrada ao cliente e usada no fator do Fio B é a de 17%. **Antes era 1,15 fixo**, sem origem documentada.
- **DMED:** sem fatura conferida; usa ICMS 18% e o PIS/COFINS da Cemig.
- Para fixar a tarifa sem calcular, use `SIMULADOR_<D>_TARIFA_KWH`. Para trocar só os tributos, use `SIMULADOR_<D>_ICMS_PCT`, `SIMULADOR_<D>_PIS_COFINS_PCT` e, para a faixa de ICMS reduzido, `SIMULADOR_<D>_ICMS_FAIXA_KWH` e `SIMULADOR_<D>_ICMS_FAIXA_PCT` (Celesc: 150 e 12; use `ICMS_FAIXA_KWH=0` para desligar a faixa). O PIS/COFINS muda todo mês; revise de vez em quando com uma fatura recente.

**Fio B por kWh.** A tarifa do simulador inclui tributos e a da ANEEL não, então o Fio B recebe o mesmo fator de tributos de cada distribuidora:

```text
Fio B com tributos = TUSD / 1000 × (1 − TUSD compensada) × (tarifa com tributos ÷ tarifa sem tributos)
Celesc: 414,04 / 1000 × (1 − 0,7595) × 1,236 ≈ 0,0996 × 1,236 ≈ 0,123 R$/kWh (fator da faixa de 17%)
Cemig:  593,08 / 1000 × (1 − 0,6608) × 1,272 ≈ 0,2012 × 1,272 ≈ 0,256 R$/kWh
```

**Valor da conta e iluminação pública.** Quando o cliente informa o valor da conta, o simulador converte esse valor em kWh pela tarifa com tributos (por faixa, na Celesc). A conta também traz a contribuição de iluminação pública (COSIP/CIP), que não é energia. Nas faturas conferidas ela foi 14,6% da conta (Cemig, Alfenas), 15,8% (Celesc residencial, Palhoça) e 17,7% (Celesc rural). Por isso o simulador **desconta 15% do valor da conta** antes da conversão, nas duas praças. O percentual muda com o município e a faixa de consumo; ajuste com `SIMULADOR_SC_ILUMINACAO_PUBLICA_PCT` e `SIMULADOR_MG_ILUMINACAO_PUBLICA_PCT` (ou `SIMULADOR_ILUMINACAO_PUBLICA_PCT` para as duas; `0` não desconta). O valor descontado aparece no lead e na mensagem do WhatsApp. Quando o cliente informa o consumo em kWh, nada é descontado. Bandeiras amarela ou vermelha também aumentam a conta; o simulador usa a tarifa sem bandeira.

O código faz a conta a partir dos parâmetros. **Revise os valores a cada reajuste anual de cada distribuidora** e, ao virar o ano, confira o percentual de TUSD compensada.

Fonte da Celesc em PDF: https://www.celesc.com.br/arquivos/geral/RESOLUCAO-HOMOLOGATORIA-N-3.602-DE-18-DE-AGOSTO-DE-2026.pdf. Tarifas da Cemig publicadas pela distribuidora: https://www.cemig.com.br/valores-e-tarifas/tarifas-vigentes/ (B1 residencial normal, bandeira verde, antes de impostos: 0,90329 R$/kWh, igual à soma TUSD + TE acima).

### Variáveis de ambiente

Veja `.env.example`. Valores **gerais** valem para as duas praças; `SIMULADOR_SC_*` e `SIMULADOR_MG_*` substituem só naquela praça.

Por praça (geral ou com `SC_`/`MG_`):

- `SIMULADOR_WHATSAPP`, `SIMULADOR_SC_WHATSAPP`, `SIMULADOR_MG_WHATSAPP` — número que recebe as mensagens, com DDD (ex.: `48999990000`; o `55` é adicionado se faltar). Vazio: o botão do WhatsApp fica oculto e a página diz que a equipe vai chamar o cliente.
- `SIMULADOR_KIT_CUSTO_WP_MIN` e `SIMULADOR_KIT_CUSTO_WP_MAX` (ou `SIMULADOR_MG_KIT_CUSTO_WP_MIN`...) — custo do kit (só equipamentos) por Wp, em R$/Wp, para os extremos da faixa. Não inclua lucro, instalação, engenharia nem impostos: o motor de precificação soma esses itens. Configure os dois juntos.
- `SIMULADOR_IMPOSTO_PCT` (ou `SIMULADOR_SC_IMPOSTO_PCT`, `SIMULADOR_MG_IMPOSTO_PCT`) — imposto em % aplicado só no simulador (padrão 0), por dentro do preço final: preço = base / (1 − imposto). Não altera a taxa do formulário comercial nem das propostas internas.
- `SIMULADOR_SC_HSP`, `SIMULADOR_MG_HSP` — HSP médio da praça em h/dia, se quiser substituir o do CRESESB.
- `SIMULADOR_SC_CIDADES`, `SIMULADOR_MG_CIDADES` — lista de cidades da praça (veja "Praças e cidades").
- `SIMULADOR_ILUMINACAO_PUBLICA_PCT`, `SIMULADOR_SC_ILUMINACAO_PUBLICA_PCT`, `SIMULADOR_MG_ILUMINACAO_PUBLICA_PCT` — percentual da conta estimado como iluminação pública e descontado antes da conversão em kWh (padrão 15).
- `SIMULADOR_SC_EMPRESA_MARCA`, `_UNIDADE`, `_RAZAO_SOCIAL`, `_CNPJ`, `_NOME_WHATSAPP` (e os mesmos com `MG_`) — empresa responsável pela praça (veja "Empresa responsável por praça"). Só por praça, sem valor geral.

Por distribuidora (`CELESC`, `CEMIG` ou `DMED` no lugar de `<D>`):

- `SIMULADOR_<D>_ICMS_PCT`, `SIMULADOR_<D>_PIS_COFINS_PCT` — ICMS (o da faixa principal) e PIS + COFINS efetivo, usados para calcular a tarifa com tributos.
- `SIMULADOR_<D>_ICMS_FAIXA_KWH`, `SIMULADOR_<D>_ICMS_FAIXA_PCT` — faixa inicial de consumo com ICMS reduzido (Celesc: 150 kWh a 12%; `0` desliga).
- `SIMULADOR_<D>_TARIFA_KWH` — opcional: tarifa com tributos fixa, que substitui o cálculo.
- `SIMULADOR_<D>_TUSD_B1_MWH` — TUSD B1 convencional residencial em R$/MWh, sem tributos.
- `SIMULADOR_<D>_TUSD_COMPENSADA_PCT` — percentual da TUSD compensada no SCEE.
- `SIMULADOR_<D>_TARIFA_SEM_TRIBUTOS_KWH` — tarifa B1 sem tributos, TUSD + TE.
- `SIMULADOR_<D>_FIO_B_KWH` — opcional: Fio B final em R$/kWh, com tributos, que substitui o cálculo. Use `0` para não descontar o Fio B.
- Os nomes antigos sem distribuidora (`SIMULADOR_TARIFA_KWH`, `SIMULADOR_TUSD_B1_MWH`, `SIMULADOR_TUSD_COMPENSADA_PCT`, `SIMULADOR_TARIFA_SEM_TRIBUTOS_KWH`, `SIMULADOR_FIO_B_KWH`) continuam valendo, **só para a Celesc**.

Gerais:

- `SIMULADOR_SIMULTANEIDADE_PCT` — parte da geração consumida na hora, que não paga Fio B (padrão 30, residencial).
- `SIMULADOR_LIMITE_POR_IP` — simulações por IP a cada 15 minutos (padrão 8).
- `SIMULADOR_VE_KM_MES`, `SIMULADOR_VE_CONSUMO_KWH_100KM`, `SIMULADOR_VE_PERDAS_RECARGA_PCT`, `SIMULADOR_VE_KM_POR_LITRO` — carro elétrico (padrões 1.000, 16, 10 e 11; veja "Carro elétrico").
- `SIMULADOR_GASOLINA_LITRO`, `SIMULADOR_GASOLINA_DATA`, `SIMULADOR_GASOLINA_FONTE` (ou com `SC_`/`MG_`, por praça) — preço da gasolina comum, data e fonte do levantamento (ANP).
- `SIMULADOR_AVALIACOES_ARQUIVO` — arquivo JSON com as avaliações do Google (padrão `/var/lib/solarpro/avaliacoes.json`; veja "Avaliações do Google"). Ausente ou inválido: a seção não aparece.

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

### Publicar num servidor próprio

O guia completo para publicar em `painelsolarbr.com.br` (VPS Ubuntu 24.04, Caddy com HTTPS, systemd, firewall e backup diário) está em [`deploy/README.md`](deploy/README.md). Em produção:

- `PUBLIC_FEATURES=simulador` deixa públicos só o `/simular`, a privacidade e a tela de login. O link de proposta enviado ao cliente (`/cliente.html#...` e a API dele) é sempre público: cada link só abre a proposta do seu token. Acrescente `portal` ou `diagnostico` para liberar os demais grupos. Ausente ou vazio, tudo fica disponível, como no uso local.
- `TRUST_PROXY=127.0.0.1,::1` faz o servidor aceitar `X-Forwarded-For` e `X-Forwarded-Proto` apenas do Caddy local. Assim o limite por IP usa o IP real do visitante e o cookie recebe `Secure` sob HTTPS.
- O primeiro administrador é criado no servidor com `node deploy/criar-admin.js`. A configuração inicial pelo navegador fica bloqueada com `PUBLIC_URL` definido ou quando o pedido chega por proxy.
- Todas as respostas levam Content-Security-Policy (`script-src 'self'`, `frame-ancestors 'none'`), `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy` e, sob HTTPS, HSTS.
- `SOLARPRO_DATA_DIR` define a pasta do banco (em produção, `/var/lib/solarpro`).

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

Os testes verificam preenchimento do modelo, sistemas híbridos, autenticação, aceite, concorrência, revisão, bloqueio de assinatura desatualizada, imutabilidade após assinatura e persistência após reiniciar. `tests/simulator.test.js` cobre o cálculo do simulador público (conversão da conta, dimensionamento, faixa de preço, validação, mensagem do WhatsApp, empresa responsável por praça e CNPJ) e a rota que grava o lead com origem `simulador`, incluindo o limite por IP, a empresa responsável no lead e o controlador dos dados em `/privacidade`; e o carro elétrico (padrões, validação, sistema só da casa × casa + carro, gasolina evitada, gravação no lead e filtro do painel). `tests/reviews.test.js` cobre as avaliações do Google: leitura do arquivo, cache e releitura, ordem, limite, nomes abreviados, links só do Google, praça SC usando as de MG com rótulo e a rota pública.
