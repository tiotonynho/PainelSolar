(function(root,factory){
  if(typeof module!=='undefined'&&module.exports)module.exports=factory();
  else root.PricingConfig=factory();
})(typeof window==='undefined'?globalThis:window,()=>{
'use strict';

const PRICING_MODES = Object.freeze({LEGACY: 'LEGACY', STANDARD: 'STANDARD'});
const TAX_BASES = Object.freeze({
  DIRECT_COST: 'DIRECT_COST',
  PRICE_BEFORE_TAX: 'PRICE_BEFORE_TAX',
  CUSTOMER_PRICE: 'CUSTOMER_PRICE',
  LEGACY_KIT_COST: 'LEGACY_KIT_COST'
});
const COMMISSION_BASES = Object.freeze({
  DIRECT_COST: 'DIRECT_COST',
  PRICE_BEFORE_TAX: 'PRICE_BEFORE_TAX'
});
const FREIGHT_STATUSES = Object.freeze({KNOWN: 'KNOWN', UNKNOWN: 'UNKNOWN', UNAVAILABLE: 'UNAVAILABLE', NOT_APPLICABLE: 'NOT_APPLICABLE'});

// Não há percentuais comerciais padrão neste módulo. Percentuais devem vir da
// proposta, de configuração administrativa aprovada ou do modo legado.
const PRICING_CONFIG = Object.freeze({
  currency: 'BRL',
  monetaryUnit: 'centavos',
  ratesUnit: 'decimal',
  modes: PRICING_MODES,
  taxBases: TAX_BASES,
  commissionBases: COMMISSION_BASES,
  freightStatuses: FREIGHT_STATUSES
});

// Parâmetros do simulador público (/simular). Os valores técnicos e as taxas
// LEGACY repetem os padrões já usados no formulário comercial (index.html):
// performance ratio 0,74, módulo de 550 W, lucro 49%, instalação 23,08%,
// engenharia 12% e impostos 0%. A ligação BIPHASIC usa a disponibilidade de
// 50 kWh da tabela do SolarSizingEngine.
// Tarifa, Fio B e irradiação variam por praça e distribuidora: veja
// SIMULATOR_DISTRIBUTORS e SIMULATOR_REGIONS abaixo.
// O custo do kit por Wp NÃO tem padrão: sem ele o simulador não mostra faixa
// de preço. Configure-o por variáveis de ambiente (ver .env.example e README).
const SIMULATOR_DEFAULTS = Object.freeze({
  performanceRatio: 0.74,
  modulePowerWp: 550,
  connectionType: 'BIPHASIC',
  legacyRates: Object.freeze({marginRate: 0.49, installationRateDecimal: 0.2308, engineeringRateDecimal: 0.12, taxRateDecimal: 0}),
  kitCostPerWpMin: null,
  kitCostPerWpMax: null,
  whatsappNumber: '',
  rateLimitPerIp: 8,
  rateLimitWindowMs: 15 * 60 * 1000,
  // Imposto do simulador, por dentro do preço final (base CUSTOMER_PRICE). Padrão 0.
  taxOnPriceRate: 0,
  // Parcela da geração consumida no instante em que é gerada (não passa pela
  // rede e não paga Fio B). Padrão de 30% para residencial, configurável.
  simultaneityRate: 0.30,
  // Iluminação pública (COSIP/CIP) estimada como % da conta e descontada antes de
  // converter a conta em kWh. Nas faturas conferidas: 14,6% (Cemig, Alfenas),
  // 15,8% (Celesc residencial) e 17,7% (Celesc rural). Padrão 15%, por praça.
  publicLightingRate: 0.15,
  minConsumptionKwh: 80,
  maxConsumptionKwh: 20000
});

// Carro elétrico no simulador (opcional): o consumo dos veículos é somado ao da casa.
// Energia por veículo = km/mês × kWh/100 km ÷ 100 × (1 + perdas de recarga).
// - Consumo padrão 16 kWh/100 km. Faixa típica de carros elétricos compactos e médios:
//   13 a 20 kWh/100 km. No PBEV (Programa Brasileiro de Etiquetagem Veicular,
//   Inmetro/Conpet) o consumo dos elétricos vem em MJ/km (1 kWh = 3,6 MJ; 16 kWh/100 km
//   = 0,576 MJ/km). O padrão fica na parte de cima da faixa para cobrir uso real
//   (ar-condicionado, estrada, trânsito). Confira a tabela PBEV vigente do modelo do cliente.
// - Perdas de recarga 10%: energia perdida no carregador e na bateria entre a tomada e a
//   bateria em recarga AC residencial. Se o consumo usado já for medido na tomada, use 0.
// - Carro a combustão 11 km/L com gasolina: compacto/médio em uso real misto, um pouco
//   abaixo dos valores etiquetados no PBEV.
// - Preço da gasolina: por praça, em SIMULATOR_REGIONS (fuel), com fonte e data.
// Configurável por SIMULADOR_VE_* e SIMULADOR_<PRAÇA>_GASOLINA_* (veja o README).
const SIMULATOR_EV_DEFAULTS = Object.freeze({
  maxVehicles: 3,
  defaultKmPerMonth: 1000,
  maxKmPerMonth: 10000,
  kwhPer100Km: 16,
  minKwhPer100Km: 8,
  maxKwhPer100Km: 40,
  chargingLossRate: 0.10,
  combustionKmPerLiter: 11
});

// Distribuidoras (B1 convencional residencial). Valores sem tributos da Resolução
// Homologatória (REH) da ANEEL vigente, conferidos na base de dados abertos da ANEEL
// "Tarifas homologadas" e "Componentes tarifárias" (dadosabertos.aneel.gov.br).
// TUSD compensada no SCEE (GD II): 1 − transição da Lei 14.300 × (TUSD Fio B ÷ TUSD).
// A transição é 60% em 2026 e 75% em 2027; usamos 2027, mais conservador. Na Celesc
// a fórmula reproduz a Tabela 4 da REH 3.602/2026 (80,76% e 75,95%).
// Tarifa com tributos (converte a conta em kWh e calcula a economia), "por dentro",
// como na fatura: sem tributos ÷ (1 − PIS/COFINS) ÷ (1 − ICMS). tariffPerKwh null =
// calcular; um número fixo substitui o cálculo. Não inclui bandeira tarifária nem
// iluminação pública. Revisar a cada reajuste anual de cada distribuidora.
const SIMULATOR_DISTRIBUTORS = Object.freeze({
  CELESC: Object.freeze({
    name: 'Celesc',
    state: 'SC',
    source: 'ANEEL REH nº 3.602/2026 (Celesc-DIS), vigente de 22/08/2026 a 21/08/2027',
    nextReview: 'agosto de 2027',
    tusdB1PerMwh: 414.04,
    teB1PerMwh: 345.71,
    tariffWithoutTaxesPerKwh: 0.75975,
    // Tabela 4, 01/01/2027 a 21/06/2027 (80,76% até 31/12/2026). Fio B 132,79 R$/MWh.
    tusdCompensatedRate: 0.7595,
    // ICMS residencial em SC (Lei 10.297/1996, art. 19): 12% nos primeiros 150 kWh
    // (III, a) e 17% no restante (I). PIS/COFINS efetivo varia por mês: 0,64% e 2,47%
    // nas faturas conferidas; padrão 2,5%, o maior visto. Resultado: 0,8855 (até
    // 150 kWh) e 0,9388 R$/kWh (acima). Reproduz a fatura residencial com 0,64%.
    icmsRate: 0.17,
    icmsReducedUpToKwh: 150,
    icmsReducedRate: 0.12,
    pisCofinsRate: 0.025,
    tariffPerKwh: null,
    fioBPerKwh: null
  }),
  CEMIG: Object.freeze({
    name: 'Cemig',
    state: 'MG',
    source: 'ANEEL REH nº 3.589/2026 (Cemig-D), vigente de 28/05/2026 a 27/05/2027',
    nextReview: 'maio de 2027',
    tusdB1PerMwh: 593.08,
    teB1PerMwh: 310.21,
    tariffWithoutTaxesPerKwh: 0.90329,
    // TUSD Fio B 268,19 R$/MWh = 45,22% da TUSD: 72,87% em 2026 e 66,08% em 2027.
    tusdCompensatedRate: 0.6608,
    // ICMS 18% (Decreto MG 48.456/2022); PIS 0,73% e COFINS 3,37% da fatura Cemig de
    // set/2026, que este cálculo reproduz (0,92214 com bandeira amarela → 1,17264).
    // Sem bandeira: 0,90329 ÷ 0,959 ÷ 0,82 ≈ 1,1487 R$/kWh.
    icmsRate: 0.18,
    pisCofinsRate: 0.041,
    tariffPerKwh: null,
    fioBPerKwh: null
  }),
  DMED: Object.freeze({
    name: 'DME Distribuição (DMED)',
    state: 'MG',
    source: 'ANEEL REH nº 4.369/2026 (DMED), vigente de 22/11/2026 a 21/11/2027',
    nextReview: 'novembro de 2027',
    tusdB1PerMwh: 483.76,
    teB1PerMwh: 220.12,
    tariffWithoutTaxesPerKwh: 0.70388,
    // TUSD Fio B 224,88 R$/MWh = 46,49% da TUSD: 72,11% em 2026 e 65,14% em 2027.
    tusdCompensatedRate: 0.6514,
    // Mesmos tributos da fatura Cemig (ICMS 18%, PIS/COFINS de MG estimados): ≈ 0,8951.
    icmsRate: 0.18,
    pisCofinsRate: 0.041,
    tariffPerKwh: null,
    fioBPerKwh: null
  })
});

// Praças de atendimento. Cada cidade aponta para a distribuidora que a atende
// (conferido na relação de empreendimentos de GD da ANEEL). A irradiação (HSP) é a
// do CRESESB SunData (Atlas Brasileiro de Energia Solar, 2ª ed., 2017), no plano
// inclinado de maior média anual, no ponto da cidade de referência da praça.
// Kit, imposto e WhatsApp podem ser trocados por praça nas variáveis de ambiente.
const SIMULATOR_REGIONS = Object.freeze({
  SC: Object.freeze({
    label: 'Grande Florianópolis',
    state: 'SC',
    defaultDistributor: 'CELESC',
    // Florianópolis (27,601° S; 48,549° O), inclinação 22° N: média 4,47 kWh/m²·dia.
    hspSource: 'CRESESB SunData, Florianópolis/SC, plano inclinado 22° N',
    // Empresa que atende e assina os contratos na praça. Código de Defesa do
    // Consumidor: o cliente sabe quem é o fornecedor desde o primeiro contato.
    // Em SC a marca anunciada é a Pórtico, mas o fornecedor é a GoTex IT Ltda (mesmo dono).
    // Configurável por SIMULADOR_SC_EMPRESA_* (veja o README).
    company: Object.freeze({
      brand: 'Pórtico Solar Energy',
      unit: 'unidade SC',
      legalName: 'GoTex IT Ltda',
      cnpj: '60.553.533/0001-22',
      whatsappName: 'Pórtico Solar, unidade SC (GoTex IT)'
    }),
    // Gasolina comum, preço médio de revenda em SC: ANP, Levantamento de Preços de
    // Combustíveis, semana de 29/11 a 05/12/2026 (154 postos), conferido na planilha
    // oficial resumo_semanal_lpc_2026_11_29-2026_12_05.xlsx (aba ESTADOS). Revisar com frequência.
    fuel: Object.freeze({gasolinePricePerLiter: 6.31, date: '29/11 a 05/12/2026', source: 'ANP, Levantamento de Preços de Combustíveis, média de SC'}),
    monthlyHspProfile: Object.freeze([5.44, 5.32, 4.95, 4.34, 3.84, 3.37, 3.45, 4.06, 3.82, 4.34, 5.20, 5.49]),
    cities: Object.freeze([
      Object.freeze({name: 'Florianópolis', distributor: 'CELESC'}),
      Object.freeze({name: 'São José', distributor: 'CELESC'}),
      Object.freeze({name: 'Biguaçu', distributor: 'CELESC'}),
      Object.freeze({name: 'Palhoça', distributor: 'CELESC'})
    ])
  }),
  MG: Object.freeze({
    label: 'Sul de Minas',
    state: 'MG',
    defaultDistributor: 'CEMIG',
    // Alfenas (21,401° S; 45,949° O), inclinação 21° N: média 5,17 kWh/m²·dia.
    hspSource: 'CRESESB SunData, Alfenas/MG, plano inclinado 21° N',
    // CNPJ ainda não definido: vazio, configurável por SIMULADOR_MG_EMPRESA_CNPJ.
    company: Object.freeze({
      brand: 'Pórtico Solar Energy',
      unit: '',
      legalName: 'Pórtico Solar Energy',
      cnpj: '',
      whatsappName: 'Pórtico Solar'
    }),
    // Gasolina comum em MG: ANP, Levantamento de Preços de Combustíveis, semana de
    // 29/11 a 05/12/2026 (475 postos). Revisar com frequência.
    fuel: Object.freeze({gasolinePricePerLiter: 6.37, date: '29/11 a 05/12/2026', source: 'ANP, Levantamento de Preços de Combustíveis, média de MG'}),
    monthlyHspProfile: Object.freeze([5.18, 5.61, 5.09, 5.19, 4.82, 4.67, 4.98, 5.70, 5.38, 5.33, 4.94, 5.13]),
    cities: Object.freeze(['Alfenas', 'Alterosa', 'Areado', 'Campo do Meio', 'Campos Gerais', 'Carmo do Rio Claro', 'Divisa Nova', 'Fama', 'Machado', 'Paraguaçu', 'Poço Fundo', 'Serrania', 'Três Pontas', 'Varginha'].map(name => Object.freeze({name, distributor: 'CEMIG'})))
  })
});

// Rodapé da última página da proposta (painel, PDF impresso e link do cliente).
// Região pela UF do cliente (proposal.state): SC → SC; qualquer outra ou vazia → MG.
// Telefones = SIMULADOR_SC_WHATSAPP / SIMULADOR_MG_WHATSAPP (deploy/producao.env.example);
// ponytail: repetidos aqui porque a proposta é montada no navegador, sem acesso ao env do servidor.
const PROPOSAL_FOOTER = Object.freeze({
  MG: Object.freeze({company: 'Pórtico Solar Energy - Alfenas-MG', email: 'porticosolar@gmail.com', phone: '(35) 98409-2508'}),
  SC: Object.freeze({company: 'GoTex Tecnologia e Infraestrutura - Biguaçu-SC', email: 'gotextecnologia@gmail.com', phone: '(48) 99160-1152'})
});
function proposalFooter(state){
  const region = PROPOSAL_FOOTER[String(state || '').trim().toUpperCase() === 'SC' ? 'SC' : 'MG'];
  return {company: region.company, contact: region.email + ' • ' + region.phone};
}

return {PROPOSAL_FOOTER, proposalFooter, PRICING_CONFIG, PRICING_MODES, TAX_BASES, COMMISSION_BASES, FREIGHT_STATUSES, SIMULATOR_DEFAULTS, SIMULATOR_EV_DEFAULTS, SIMULATOR_DISTRIBUTORS, SIMULATOR_REGIONS};
});
