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
// tarifa 1,15 R$/kWh, HSP 5,1675 h/dia (média do perfil mensal do
// SolarSizingEngine), performance ratio 0,74, módulo de 550 W, lucro 49%,
// instalação 23,08%, engenharia 12% e impostos 0%. A ligação BIPHASIC usa a
// disponibilidade de 50 kWh da tabela do SolarSizingEngine.
// O custo do kit por Wp NÃO tem padrão: sem ele o simulador não mostra faixa
// de preço. Configure-o por variáveis de ambiente (ver .env.example e README).
const SIMULATOR_DEFAULTS = Object.freeze({
  tariffPerKwh: 1.15,
  hsp: 5.1675,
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
  // Lei 14.300/2022, art. 27: parcela do Fio B paga sobre a energia compensada
  // (15% 2023, 30% 2024, 45% 2025, 60% 2026, 75% 2027, 90% 2028). Padrão: 60% (2026).
  fioBChargeRate: 0.60,
  // Componente TUSD Fio B da distribuidora (R$/kWh). Sem padrão: depende da
  // resolução homologatória da ANEEL vigente para a Celesc.
  fioBPerKwh: null,
  // Parcela da geração consumida no instante em que é gerada (não passa pela
  // rede e não paga Fio B). Padrão de 30% para residencial, configurável.
  simultaneityRate: 0.30,
  minConsumptionKwh: 80,
  maxConsumptionKwh: 20000,
  cities: Object.freeze(['Florianópolis', 'Biguaçu', 'Palhoça'])
});

return {PRICING_CONFIG, PRICING_MODES, TAX_BASES, COMMISSION_BASES, FREIGHT_STATUSES, SIMULATOR_DEFAULTS};
});
