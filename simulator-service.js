'use strict';

// Simulador público de energia solar (/simular).
// Usa o SolarSizingEngine para o dimensionamento e o PricingEngine (modo LEGACY,
// com as taxas do formulário comercial) para a faixa de preço. Nada aqui gera
// valor fechado: o preço é sempre uma faixa entre os custos de kit por Wp
// mínimo e máximo configurados.

const SolarSizingEngine=require('./solar-sizing-engine');
const PricingEngine=require('./pricing-engine');
const {SIMULATOR_DEFAULTS}=require('./pricing-config');

const ROOF_TYPES=Object.freeze({
  TILE:'Telha cerâmica ou de concreto',
  FIBROCEMENT:'Fibrocimento',
  METAL:'Telha metálica',
  FLAT:'Laje',
  OTHER:'Outro',
  NOT_SURE:'Não sei'
});
const OTHER_CITY='Outra';

const fail=(message,status=400)=>Object.assign(new Error(message),{status});
const finite=value=>typeof value==='number'&&Number.isFinite(value);

function parseNumber(value){
  if(value===undefined||value===null||value==='')return null;
  if(typeof value==='number')return value;
  let text=String(value).trim().replace(/[R$\s]/g,'');
  if(text.includes(',')&&text.includes('.'))text=text.replace(/\./g,'').replace(',','.');
  else if(text.includes(','))text=text.replace(',','.');
  if(!/^\d+(\.\d+)?$/.test(text))return NaN;
  return Number(text);
}

function envNumber(env,name,fallback){
  const raw=env[name];
  if(raw===undefined||raw===null||String(raw).trim()==='')return fallback;
  const value=parseNumber(raw);
  if(!finite(value)||value<0)throw new Error(`Variável ${name} inválida: ${raw}`);
  return value;
}

function envPercent(env,name,fallbackRate){
  const value=envNumber(env,name,null);
  if(value===null)return fallbackRate;
  if(value>100)throw new Error(`Variável ${name} inválida: use um percentual entre 0 e 100.`);
  return value/100;
}

// Lê a configuração do simulador: padrões de pricing-config sobrescritos pelo
// ambiente (SIMULADOR_*) e, por último, por overrides explícitos (testes).
function loadSimulatorConfig(env=process.env,overrides={}){
  const config={
    ...SIMULATOR_DEFAULTS,
    // SIMULADOR_IMPOSTO_PCT vale só para o simulador; o formulário comercial mantém sua própria taxa.
    legacyRates:{...SIMULATOR_DEFAULTS.legacyRates,taxRateDecimal:envPercent(env,'SIMULADOR_IMPOSTO_PCT',SIMULATOR_DEFAULTS.legacyRates.taxRateDecimal)},
    tariffPerKwh:envNumber(env,'SIMULADOR_TARIFA_KWH',SIMULATOR_DEFAULTS.tariffPerKwh),
    kitCostPerWpMin:envNumber(env,'SIMULADOR_KIT_CUSTO_WP_MIN',SIMULATOR_DEFAULTS.kitCostPerWpMin),
    kitCostPerWpMax:envNumber(env,'SIMULADOR_KIT_CUSTO_WP_MAX',SIMULATOR_DEFAULTS.kitCostPerWpMax),
    rateLimitPerIp:envNumber(env,'SIMULADOR_LIMITE_POR_IP',SIMULATOR_DEFAULTS.rateLimitPerIp),
    whatsappNumber:normalizeWhatsappNumber(env.SIMULADOR_WHATSAPP??SIMULATOR_DEFAULTS.whatsappNumber),
    ...overrides
  };
  if(!(config.tariffPerKwh>0))throw new Error('SIMULADOR_TARIFA_KWH deve ser maior que zero.');
  if(!(config.rateLimitPerIp>=1))throw new Error('SIMULADOR_LIMITE_POR_IP deve ser pelo menos 1.');
  const min=config.kitCostPerWpMin,max=config.kitCostPerWpMax;
  if((min===null)!==(max===null))throw new Error('Configure SIMULADOR_KIT_CUSTO_WP_MIN e SIMULADOR_KIT_CUSTO_WP_MAX juntos.');
  if(min!==null&&(!(min>0)||!(max>=min)))throw new Error('O custo do kit por Wp deve ser positivo e o máximo maior ou igual ao mínimo.');
  return config;
}

// wa.me exige o código do país: números só com DDD (10 ou 11 dígitos) recebem 55.
function normalizeWhatsappNumber(value){
  const digits=String(value||'').replace(/\D/g,'');
  return digits.length===10||digits.length===11?'55'+digits:digits;
}

function normalizePhone(value){
  let digits=String(value||'').replace(/\D/g,'');
  if(digits.length>=12&&digits.startsWith('55'))digits=digits.slice(2);
  if(!/^[1-9]{2}9?\d{8}$/.test(digits))throw fail('Informe um WhatsApp válido com DDD.');
  return digits;
}

function validateSimulatorInput(data,config){
  if(!data||typeof data!=='object'||Array.isArray(data))throw fail('Dados inválidos.');
  if(data.website)throw fail('Não foi possível enviar a simulação.');
  if(data.privacyAccepted!==true)throw fail('Confirme que concorda com o uso dos dados para receber o orçamento.');
  const name=String(data.name||'').trim().replace(/\s+/g,' ');
  if(name.length<2||name.length>120||/[<>]/.test(name))throw fail('Informe seu nome.');
  const phone=normalizePhone(data.phone);
  const citySelected=String(data.city||'').trim().normalize('NFC');
  let city;
  if(config.cities.includes(citySelected))city=citySelected;
  else if(citySelected===OTHER_CITY){
    city=String(data.otherCity||'').trim();
    if(city.length<2||city.length>120||/[<>]/.test(city))throw fail('Informe o nome da sua cidade.');
  }else throw fail('Selecione a cidade da instalação.');
  const roofType=String(data.roofType||'').trim().toUpperCase();
  if(!ROOF_TYPES[roofType])throw fail('Selecione o tipo de telhado.');
  const kwh=parseNumber(data.consumptionKwh),bill=parseNumber(data.billAmount);
  let consumptionKwh,billAmount=null,inputMode;
  if(kwh!==null){
    if(!finite(kwh))throw fail('Informe o consumo em kWh apenas com números.');
    consumptionKwh=kwh;inputMode='kwh';
  }else if(bill!==null){
    if(!finite(bill)||bill<=0)throw fail('Informe o valor da conta apenas com números.');
    billAmount=bill;consumptionKwh=bill/config.tariffPerKwh;inputMode='bill';
  }else throw fail('Informe o valor médio da conta de luz ou o consumo médio em kWh.');
  if(consumptionKwh<config.minConsumptionKwh)throw fail(`Para simular, o consumo precisa ser de pelo menos ${config.minConsumptionKwh} kWh por mês. Fale com a equipe para casos menores.`);
  if(consumptionKwh>config.maxConsumptionKwh)throw fail('Consumo acima do limite do simulador. Fale com a equipe para um estudo personalizado.');
  return {name,phone,city,outsideServiceArea:citySelected===OTHER_CITY,roofType,wantsBattery:data.wantsBattery===true,inputMode,billAmount,consumptionKwh};
}

function roundDown(value,step){return Math.floor(value/step)*step;}
function roundUp(value,step){return Math.ceil(value/step)*step;}

function priceForKitCost(kitCostCents,config){
  const result=PricingEngine.calculateLegacyPricing({kitCostCents,legacyRates:config.legacyRates});
  return result.price.customerPrice/100;
}

// Cálculo puro da simulação a partir de dados já validados.
function simulate(input,config){
  const sizing=SolarSizingEngine.calculateSizing({
    monthlyConsumptionKwh:input.consumptionKwh,
    connectionType:config.connectionType,
    hsp:config.hsp,
    performanceRatio:config.performanceRatio,
    modulePowerWp:config.modulePowerWp
  });
  const monthlyGenerationKwh=sizing.estimatedMonthlyGenerationKwh;
  const compensatedMonthlyKwh=Math.min(monthlyGenerationKwh,sizing.compensableConsumptionKwh);
  const monthlySavings=compensatedMonthlyKwh*config.tariffPerKwh;
  const annualSavings=monthlySavings*12;
  let priceRange=null,paybackYears=null;
  if(config.kitCostPerWpMin!==null&&config.kitCostPerWpMax!==null){
    const minPrice=priceForKitCost(Math.round(sizing.installedDcPowerWp*config.kitCostPerWpMin*100),config);
    const maxPrice=priceForKitCost(Math.round(sizing.installedDcPowerWp*config.kitCostPerWpMax*100),config);
    priceRange={min:roundDown(minPrice,100),max:roundUp(maxPrice,100)};
    if(annualSavings>0)paybackYears={min:priceRange.min/annualSavings,max:priceRange.max/annualSavings};
  }
  return {
    inputMode:input.inputMode,
    billAmount:input.billAmount,
    consumptionKwh:input.consumptionKwh,
    tariffPerKwh:config.tariffPerKwh,
    installedKwp:sizing.installedDcPowerWp/1000,
    moduleCount:sizing.moduleCount,
    modulePowerWp:sizing.modulePowerWp,
    monthlyGenerationKwh,
    annualGenerationKwh:sizing.estimatedAnnualGenerationKwh,
    monthlySavings,
    annualSavings,
    priceRange,
    paybackYears,
    wantsBattery:input.wantsBattery,
    roofType:input.roofType,
    assumptions:{
      hsp:config.hsp,performanceRatio:config.performanceRatio,connectionType:config.connectionType,
      availabilityConsumptionKwh:sizing.availabilityConsumptionKwh
    }
  };
}

const brl=value=>value.toLocaleString('pt-BR',{style:'currency',currency:'BRL',minimumFractionDigits:0,maximumFractionDigits:0});
const num=(value,digits=0)=>value.toLocaleString('pt-BR',{minimumFractionDigits:digits,maximumFractionDigits:digits});

function summaryLines(input,result){
  const lines=[
    `Cidade: ${input.city}${input.outsideServiceArea?' (fora da área principal)':''}`,
    result.inputMode==='bill'?`Conta média: ${brl(result.billAmount)} (~${num(result.consumptionKwh)} kWh/mês)`:`Consumo médio: ${num(result.consumptionKwh)} kWh/mês`,
    `Telhado: ${ROOF_TYPES[result.roofType]}`,
    `Bateria/antiapagão: ${result.wantsBattery?'sim':'não'}`,
    `Sistema estimado: ${num(result.installedKwp,2)} kWp (${result.moduleCount} módulos de ${result.modulePowerWp} W)`,
    `Geração estimada: ${num(result.monthlyGenerationKwh)} kWh/mês`,
    `Economia estimada: ${brl(result.monthlySavings)}/mês (${brl(result.annualSavings)}/ano)`
  ];
  if(result.priceRange)lines.push(`Faixa de investimento: ${brl(result.priceRange.min)} a ${brl(result.priceRange.max)}`);
  if(result.paybackYears)lines.push(`Retorno simples: ${num(result.paybackYears.min,1)} a ${num(result.paybackYears.max,1)} anos`);
  return lines;
}

function buildLeadNotes(input,result){
  return ['Simulação pública (estimativa, sujeita a visita técnica).',`Tarifa usada: R$ ${num(result.tariffPerKwh,2)}/kWh`,...summaryLines(input,result),result.priceRange?null:'Faixa de preço não exibida: custo do kit por Wp não configurado.'].filter(Boolean).join('\n');
}

function buildWhatsappMessage(input,result,protocol){
  return [`Olá, Pórtico Solar! Fiz a simulação no site${protocol?` (protocolo ${protocol})`:''} e quero meu orçamento exato.`,`Nome: ${input.name}`,...summaryLines(input,result)].join('\n');
}

function buildWhatsappUrl(number,message){
  if(!number)return null;
  return `https://wa.me/${number}?text=${encodeURIComponent(message)}`;
}

function createRateLimiter({limit,windowMs,now=()=>Date.now()}){
  const attempts=new Map();
  return function check(key){
    const time=now(),current=attempts.get(key);
    if(attempts.size>5000)for(const [entryKey,entry] of attempts)if(entry.until<=time)attempts.delete(entryKey);
    if(!current||current.until<=time){attempts.set(key,{count:1,until:time+windowMs});return;}
    if(current.count>=limit)throw fail('Muitas simulações em pouco tempo. Aguarde alguns minutos e tente novamente.',429);
    current.count++;
  };
}

// Valida, calcula, grava o lead (origem "simulador") e devolve o resultado público.
function createSimulatorService({leadService,config=loadSimulatorConfig()}){
  const throttle=createRateLimiter({limit:config.rateLimitPerIp,windowMs:config.rateLimitWindowMs});
  function publicConfig(){
    return {cities:config.cities,otherCity:OTHER_CITY,roofTypes:ROOF_TYPES,tariffPerKwh:config.tariffPerKwh,priceRangeAvailable:config.kitCostPerWpMin!==null,whatsappAvailable:!!config.whatsappNumber};
  }
  function submit(data,{ip='unknown'}={}){
    throttle(ip||'unknown');
    const input=validateSimulatorInput(data,config);
    const result=simulate(input,config);
    const {protocol}=leadService.create({
      name:input.name,email:'',phone:input.phone,city:input.city,state:'SC',company:'portico',
      service:'Simulador solar'+(input.wantsBattery?' + bateria':''),
      notes:buildLeadNotes(input,result),source:'simulador',privacyAccepted:true
    },{ip});
    const message=buildWhatsappMessage(input,result,protocol);
    return {protocol,simulation:result,whatsappUrl:buildWhatsappUrl(config.whatsappNumber,message),whatsappMessage:message};
  }
  return {submit,publicConfig,config};
}

module.exports={ROOF_TYPES,OTHER_CITY,loadSimulatorConfig,validateSimulatorInput,simulate,buildWhatsappMessage,buildWhatsappUrl,buildLeadNotes,createRateLimiter,createSimulatorService,normalizePhone};
