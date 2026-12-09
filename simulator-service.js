'use strict';

// Simulador público de energia solar (/simular).
// Usa o SolarSizingEngine para o dimensionamento e o PricingEngine (modo LEGACY,
// com as taxas do formulário comercial) para a faixa de preço. Nada aqui gera
// valor fechado: o preço é sempre uma faixa entre os custos de kit por Wp
// mínimo e máximo configurados.

const SolarSizingEngine=require('./solar-sizing-engine');
const PricingEngine=require('./pricing-engine');
const {SIMULATOR_DEFAULTS,SIMULATOR_EV_DEFAULTS,SIMULATOR_DISTRIBUTORS,SIMULATOR_REGIONS,TAX_BASES}=require('./pricing-config');

const ROOF_TYPES=Object.freeze({
  TILE:'Telha cerâmica ou de concreto',
  FIBROCEMENT:'Fibrocimento',
  METAL:'Telha metálica',
  FLAT:'Laje',
  OTHER:'Outro',
  NOT_SURE:'Não sei'
});
const OTHER_CITY='Outra';
const CONNECTION_TYPES=Object.freeze({MONOPHASIC:'Monofásica',BIPHASIC:'Bifásica',TRIPHASIC:'Trifásica'});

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

// Fio B por kWh injetado e compensado, com tributos: a parte da TUSD B1 que a
// REH ANEEL não compensa no SCEE (já com a transição da Lei 14.300), corrigida
// pelo mesmo fator de tributos implícito na tarifa do simulador.
function calculateFioBPerKwh({tusdB1PerMwh,tusdCompensatedRate,tariffPerKwh,tariffWithoutTaxesPerKwh}){
  const withoutTaxes=tusdB1PerMwh/1000*(1-tusdCompensatedRate);
  return withoutTaxes*(tariffPerKwh/tariffWithoutTaxesPerKwh);
}

// Tarifa com tributos "por dentro", como nas faturas: PIS/COFINS e ICMS incidem
// sobre o próprio preço. Ex.: Cemig set/2026, 0,92214 ÷ (1 − 0,041) ÷ (1 − 0,18) = 1,17264.
function calculateTariffWithTaxes({tariffWithoutTaxesPerKwh,icmsRate,pisCofinsRate}){
  return tariffWithoutTaxesPerKwh/(1-pisCofinsRate)/(1-icmsRate);
}

// Faixas de tarifa com tributos: [{upToKwh,tariffPerKwh}], a última sem limite
// (upToKwh Infinity). Ex.: Celesc, ICMS 12% nos primeiros 150 kWh e 17% no resto.
function energyCostForKwh(kwh,tiers){
  let cost=0,start=0;
  for(const tier of tiers){
    const amount=Math.max(0,Math.min(kwh,tier.upToKwh)-start);
    cost+=amount*tier.tariffPerKwh;start=tier.upToKwh;
    if(kwh<=start)break;
  }
  return cost;
}

// Inverso de energyCostForKwh: quantos kWh custam esse valor de energia.
function kwhForEnergyCost(cost,tiers){
  let remaining=cost,start=0,kwh=0;
  for(const tier of tiers){
    const tierCost=(tier.upToKwh-start)*tier.tariffPerKwh;
    if(remaining<=tierCost)return kwh+remaining/tier.tariffPerKwh;
    remaining-=tierCost;kwh+=tier.upToKwh-start;start=tier.upToKwh;
  }
  return kwh;
}

function averageOf(values){return values.reduce((sum,value)=>sum+value,0)/values.length;}

// Distribuidora: padrões de SIMULATOR_DISTRIBUTORS sobrescritos por
// SIMULADOR_<ID>_*. Para a Celesc valem também os nomes antigos, sem o ID
// (SIMULADOR_TARIFA_KWH, SIMULADOR_TUSD_B1_MWH...), que eram só da Celesc.
function loadDistributor(env,id,defaults){
  const prefix=`SIMULADOR_${id}_`;
  const legacy=id==='CELESC';
  const pick=suffix=>{
    const name=prefix+suffix;
    if(env[name]!==undefined&&String(env[name]).trim()!=='')return name;
    return legacy?'SIMULADOR_'+suffix:name;
  };
  const distributor={
    id,...defaults,
    tariffPerKwh:envNumber(env,pick('TARIFA_KWH'),defaults.tariffPerKwh),
    icmsRate:envPercent(env,prefix+'ICMS_PCT',defaults.icmsRate),
    icmsReducedUpToKwh:envNumber(env,prefix+'ICMS_FAIXA_KWH',defaults.icmsReducedUpToKwh??0),
    icmsReducedRate:envPercent(env,prefix+'ICMS_FAIXA_PCT',defaults.icmsReducedRate??null),
    pisCofinsRate:envPercent(env,prefix+'PIS_COFINS_PCT',defaults.pisCofinsRate),
    tusdB1PerMwh:envNumber(env,pick('TUSD_B1_MWH'),defaults.tusdB1PerMwh),
    tusdCompensatedRate:envPercent(env,pick('TUSD_COMPENSADA_PCT'),defaults.tusdCompensatedRate),
    tariffWithoutTaxesPerKwh:envNumber(env,pick('TARIFA_SEM_TRIBUTOS_KWH'),defaults.tariffWithoutTaxesPerKwh),
    fioBPerKwh:envNumber(env,pick('FIO_B_KWH'),defaults.fioBPerKwh)
  };
  if(distributor.tariffPerKwh===null||distributor.tariffPerKwh===undefined){
    if(!(distributor.tariffWithoutTaxesPerKwh>0))throw new Error(`${pick('TARIFA_SEM_TRIBUTOS_KWH')} deve ser maior que zero.`);
    if(!(distributor.icmsRate<1&&distributor.pisCofinsRate<1))throw new Error(`Tributos de ${id} inválidos.`);
    distributor.tariffPerKwh=calculateTariffWithTaxes(distributor);
    distributor.tariffTiers=[{upToKwh:Infinity,tariffPerKwh:distributor.tariffPerKwh}];
    if(distributor.icmsReducedUpToKwh>0){
      if(!(distributor.icmsReducedRate>=0&&distributor.icmsReducedRate<1))throw new Error(`Configure ${prefix}ICMS_FAIXA_PCT.`);
      distributor.tariffTiers.unshift({upToKwh:distributor.icmsReducedUpToKwh,tariffPerKwh:calculateTariffWithTaxes({...distributor,icmsRate:distributor.icmsReducedRate})});
    }
    distributor.tariffSource='calculated';
  }else{
    distributor.tariffTiers=[{upToKwh:Infinity,tariffPerKwh:distributor.tariffPerKwh}];
    distributor.tariffSource='configured';
  }
  if(!(distributor.tariffPerKwh>0))throw new Error(`${pick('TARIFA_KWH')} deve ser maior que zero.`);
  if(distributor.fioBPerKwh===null||distributor.fioBPerKwh===undefined){
    if(!(distributor.tariffWithoutTaxesPerKwh>0))throw new Error(`${pick('TARIFA_SEM_TRIBUTOS_KWH')} deve ser maior que zero.`);
    distributor.fioBPerKwh=calculateFioBPerKwh(distributor);
    distributor.fioBSource='calculated';
  }else distributor.fioBSource='configured';
  return distributor;
}

// Lista de cidades por variável de ambiente: "Alfenas, Machado, Poços de Caldas=DMED".
// Sem "=", a cidade usa a distribuidora padrão da praça.
function parseCityList(raw,defaultDistributor,distributors,name){
  const cities=String(raw).split(/[,;\n]/).map(item=>item.trim()).filter(Boolean).map(item=>{
    const [city,distributor]=item.split('=').map(part=>part.trim());
    const id=(distributor||defaultDistributor).toUpperCase();
    if(!distributors[id])throw new Error(`Variável ${name}: distribuidora ${id} não cadastrada.`);
    return {name:city.normalize('NFC'),distributor:id};
  });
  if(!cities.length)throw new Error(`Variável ${name} sem cidades.`);
  return cities;
}

// CNPJ: 14 dígitos com os dois dígitos verificadores (módulo 11, pesos 5..2,9..2 e 6..2,9..2).
function isValidCnpj(value){
  const digits=String(value||'').replace(/\D/g,'');
  if(!/^\d{14}$/.test(digits)||/^(\d)\1{13}$/.test(digits))return false;
  const check=length=>{
    let sum=0,weight=length-7;
    for(let index=0;index<length;index++){sum+=Number(digits[index])*weight;weight=weight===2?9:weight-1;}
    const rest=sum%11;
    return rest<2?0:11-rest;
  };
  return check(12)===Number(digits[12])&&check(13)===Number(digits[13]);
}

function formatCnpj(value){
  const d=String(value||'').replace(/\D/g,'');
  return `${d.slice(0,2)}.${d.slice(2,5)}.${d.slice(5,8)}/${d.slice(8,12)}-${d.slice(12)}`;
}

// Empresa responsável pela praça: marca anunciada, unidade, razão social e CNPJ de
// quem atende e assina o contrato. SIMULADOR_<PRAÇA>_EMPRESA_* substitui o padrão
// (vazia mantém o padrão, como nas demais variáveis). O CNPJ é conferido pelos dígitos verificadores.
function loadCompany(env,regionId,defaults){
  const prefix=`SIMULADOR_${regionId}_EMPRESA_`;
  const pick=(suffix,fallback)=>{const raw=String(env[prefix+suffix]??'').trim();return raw||fallback;};
  const company={
    brand:pick('MARCA',defaults.brand),
    unit:pick('UNIDADE',defaults.unit),
    legalName:pick('RAZAO_SOCIAL',defaults.legalName),
    cnpj:pick('CNPJ',defaults.cnpj),
    whatsappName:pick('NOME_WHATSAPP',defaults.whatsappName)
  };
  if(!company.brand)throw new Error(`Configure ${prefix}MARCA.`);
  if(!company.legalName)company.legalName=company.brand;
  if(!company.whatsappName)company.whatsappName=company.brand;
  if(company.cnpj){
    if(!isValidCnpj(company.cnpj))throw new Error(`${prefix}CNPJ inválido: ${company.cnpj} (dígitos verificadores não conferem).`);
    company.cnpj=formatCnpj(company.cnpj);
  }else if(company.legalName!==company.brand)throw new Error(`Configure ${prefix}CNPJ: a marca ${company.brand} é operada por ${company.legalName}.`);
  company.identification=companyIdentification(company);
  return company;
}

// "Pórtico Solar Energy, unidade SC, operada por GoTex IT Ltda, CNPJ 60.553.533/0001-22"
function companyIdentification({brand,unit,legalName,cnpj}){
  const operated=legalName&&legalName!==brand?`, operada por ${legalName}`:'';
  return `${brand}${unit?', '+unit:''}${operated}${cnpj?', CNPJ '+cnpj:''}`;
}

// Carro elétrico: padrões de SIMULATOR_EV_DEFAULTS sobrescritos por SIMULADOR_VE_*.
function loadEvConfig(env,overrides={}){
  const ev={
    ...SIMULATOR_EV_DEFAULTS,
    defaultKmPerMonth:envNumber(env,'SIMULADOR_VE_KM_MES',SIMULATOR_EV_DEFAULTS.defaultKmPerMonth),
    kwhPer100Km:envNumber(env,'SIMULADOR_VE_CONSUMO_KWH_100KM',SIMULATOR_EV_DEFAULTS.kwhPer100Km),
    chargingLossRate:envPercent(env,'SIMULADOR_VE_PERDAS_RECARGA_PCT',SIMULATOR_EV_DEFAULTS.chargingLossRate),
    combustionKmPerLiter:envNumber(env,'SIMULADOR_VE_KM_POR_LITRO',SIMULATOR_EV_DEFAULTS.combustionKmPerLiter),
    ...(overrides||{})
  };
  if(!(ev.defaultKmPerMonth>0&&ev.defaultKmPerMonth<=ev.maxKmPerMonth))throw new Error(`SIMULADOR_VE_KM_MES deve estar entre 1 e ${ev.maxKmPerMonth}.`);
  if(!(ev.kwhPer100Km>=ev.minKwhPer100Km&&ev.kwhPer100Km<=ev.maxKwhPer100Km))throw new Error(`SIMULADOR_VE_CONSUMO_KWH_100KM deve estar entre ${ev.minKwhPer100Km} e ${ev.maxKwhPer100Km}.`);
  if(!(ev.chargingLossRate<0.5))throw new Error('SIMULADOR_VE_PERDAS_RECARGA_PCT deve ser menor que 50.');
  if(!(ev.combustionKmPerLiter>0))throw new Error('SIMULADOR_VE_KM_POR_LITRO deve ser maior que zero.');
  return ev;
}

// Gasolina por praça: SIMULADOR_<PRAÇA>_GASOLINA_LITRO (ou SIMULADOR_GASOLINA_LITRO, geral)
// e a data do levantamento em SIMULADOR_<PRAÇA>_GASOLINA_DATA, com a fonte em
// SIMULADOR_<PRAÇA>_GASOLINA_FONTE (ex.: "ANP, média de SC"). Um preço igual ao padrão mantém
// a fonte do padrão; outro preço sem fonte aparece como "valor configurado".
function loadFuel(env,regionId,defaults){
  const text=name=>String(env[name]??'').trim(),pick=suffix=>text(`SIMULADOR_${regionId}_GASOLINA_${suffix}`)||text(`SIMULADOR_GASOLINA_${suffix}`);
  const regional=`SIMULADOR_${regionId}_GASOLINA_LITRO`;
  const name=text(regional)?regional:text('SIMULADOR_GASOLINA_LITRO')?'SIMULADOR_GASOLINA_LITRO':null;
  const date=pick('DATA'),source=pick('FONTE');
  if(!name)return {...defaults,date:date||defaults.date,source:source||defaults.source};
  const price=envNumber(env,name,null);
  if(!(price>0))throw new Error(`${name} deve ser maior que zero.`);
  const same=price===defaults.gasolinePricePerLiter;
  return {gasolinePricePerLiter:price,date:date||(same?defaults.date:''),source:source||(same?defaults.source:'valor configurado')};
}

// Lê a configuração do simulador: padrões de pricing-config sobrescritos pelo
// ambiente (SIMULADOR_*) e, por último, por overrides explícitos (testes).
// Kit, imposto e WhatsApp gerais (SIMULADOR_KIT_CUSTO_WP_MIN...) valem para todas
// as praças; SIMULADOR_<PRAÇA>_* substitui só naquela praça.
function loadSimulatorConfig(env=process.env,overrides={}){
  const {regions:regionOverrides,...rest}=overrides;
  const shared={
    ...SIMULATOR_DEFAULTS,
    legacyRates:{...SIMULATOR_DEFAULTS.legacyRates},
    simultaneityRate:envPercent(env,'SIMULADOR_SIMULTANEIDADE_PCT',SIMULATOR_DEFAULTS.simultaneityRate),
    rateLimitPerIp:envNumber(env,'SIMULADOR_LIMITE_POR_IP',SIMULATOR_DEFAULTS.rateLimitPerIp),
    ...rest
  };
  if(!(shared.rateLimitPerIp>=1))throw new Error('SIMULADOR_LIMITE_POR_IP deve ser pelo menos 1.');
  shared.ev=loadEvConfig(env,rest.ev);
  const distributors={};
  for(const [id,defaults] of Object.entries(SIMULATOR_DISTRIBUTORS))distributors[id]=loadDistributor(env,id,defaults);
  const globalKit={
    min:envNumber(env,'SIMULADOR_KIT_CUSTO_WP_MIN',SIMULATOR_DEFAULTS.kitCostPerWpMin),
    max:envNumber(env,'SIMULADOR_KIT_CUSTO_WP_MAX',SIMULATOR_DEFAULTS.kitCostPerWpMax)
  };
  const globalTax=envPercent(env,'SIMULADOR_IMPOSTO_PCT',SIMULATOR_DEFAULTS.taxOnPriceRate);
  const globalWhatsapp=env.SIMULADOR_WHATSAPP??SIMULATOR_DEFAULTS.whatsappNumber;
  const regions={};
  for(const [id,defaults] of Object.entries(SIMULATOR_REGIONS)){
    const prefix=`SIMULADOR_${id}_`,has=name=>env[prefix+name]!==undefined&&String(env[prefix+name]).trim()!=='';
    const monthlyHspProfile=defaults.monthlyHspProfile.slice();
    const region={
      id,label:defaults.label,state:defaults.state,defaultDistributor:defaults.defaultDistributor,
      hspSource:defaults.hspSource,monthlyHspProfile,
      hsp:envNumber(env,prefix+'HSP',averageOf(monthlyHspProfile)),
      cities:has('CIDADES')?parseCityList(env[prefix+'CIDADES'],defaults.defaultDistributor,distributors,prefix+'CIDADES'):defaults.cities.map(city=>({...city})),
      kitCostPerWpMin:has('KIT_CUSTO_WP_MIN')||has('KIT_CUSTO_WP_MAX')?envNumber(env,prefix+'KIT_CUSTO_WP_MIN',null):globalKit.min,
      kitCostPerWpMax:has('KIT_CUSTO_WP_MIN')||has('KIT_CUSTO_WP_MAX')?envNumber(env,prefix+'KIT_CUSTO_WP_MAX',null):globalKit.max,
      taxOnPriceRate:envPercent(env,prefix+'IMPOSTO_PCT',globalTax),
      // Iluminação pública (COSIP/CIP) em R$/mês, descontada da conta antes de converter em kWh.
      // Iluminação pública (COSIP/CIP) como % da conta, descontada antes de converter em kWh.
      publicLightingRate:envPercent(env,prefix+'ILUMINACAO_PUBLICA_PCT',envPercent(env,'SIMULADOR_ILUMINACAO_PUBLICA_PCT',SIMULATOR_DEFAULTS.publicLightingRate)),
      whatsappNumber:normalizeWhatsappNumber(has('WHATSAPP')?env[prefix+'WHATSAPP']:globalWhatsapp),
      company:loadCompany(env,id,defaults.company),
      fuel:loadFuel(env,id,defaults.fuel),
      ...(regionOverrides?.[id]||{})
    };
    if(!(region.publicLightingRate<1))throw new Error(`${prefix}ILUMINACAO_PUBLICA_PCT deve ser menor que 100.`);
    if(!(region.hsp>0))throw new Error(`${prefix}HSP deve ser maior que zero.`);
    if(!(region.taxOnPriceRate>=0&&region.taxOnPriceRate<1))throw new Error(`${has('IMPOSTO_PCT')?prefix+'IMPOSTO_PCT':'SIMULADOR_IMPOSTO_PCT'} deve ser menor que 100.`);
    const min=region.kitCostPerWpMin,max=region.kitCostPerWpMax,kitName=has('KIT_CUSTO_WP_MIN')||has('KIT_CUSTO_WP_MAX')?prefix+'KIT_CUSTO_WP':'SIMULADOR_KIT_CUSTO_WP';
    if((min===null)!==(max===null))throw new Error(`Configure ${kitName}_MIN e ${kitName}_MAX juntos.`);
    if(min!==null&&(!(min>0)||!(max>=min)))throw new Error('O custo do kit por Wp deve ser positivo e o máximo maior ou igual ao mínimo.');
    for(const city of region.cities)if(!distributors[city.distributor])throw new Error(`Cidade ${city.name}: distribuidora ${city.distributor} não cadastrada.`);
    regions[id]=region;
  }
  const seen=new Set();
  for(const region of Object.values(regions))for(const city of region.cities){
    if(seen.has(city.name))throw new Error(`Cidade repetida em mais de uma praça: ${city.name}.`);
    seen.add(city.name);
  }
  return {...shared,distributors,regions,regionOrder:Object.keys(regions)};
}

// Parâmetros efetivos de uma praça e distribuidora, no formato plano usado pelo
// cálculo (tarifa, Fio B, HSP, kit, imposto e WhatsApp).
function resolveSimulationConfig(config,regionId,distributorId){
  if(!config.regions)return config;
  const region=config.regions[regionId];
  if(!region)throw fail('Selecione a região de atendimento.');
  const distributor=config.distributors[distributorId||region.defaultDistributor];
  return {
    ...config,regions:undefined,distributors:undefined,regionOrder:undefined,
    regionId:region.id,regionLabel:region.label,state:region.state,
    distributorId:distributor.id,distributorName:distributor.name,tariffSource:distributor.source,
    tariffPerKwh:distributor.tariffPerKwh,tariffTiers:distributor.tariffTiers,tusdB1PerMwh:distributor.tusdB1PerMwh,tusdCompensatedRate:distributor.tusdCompensatedRate,
    tariffWithoutTaxesPerKwh:distributor.tariffWithoutTaxesPerKwh,fioBPerKwh:distributor.fioBPerKwh,fioBSource:distributor.fioBSource,
    hsp:region.hsp,monthlyHspProfile:region.monthlyHspProfile,hspSource:region.hspSource,
    kitCostPerWpMin:region.kitCostPerWpMin,kitCostPerWpMax:region.kitCostPerWpMax,taxOnPriceRate:region.taxOnPriceRate,whatsappNumber:region.whatsappNumber,
    publicLightingRate:region.publicLightingRate,company:region.company,fuel:region.fuel
  };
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
  // Praça e cidade: uma cidade da lista define a praça e a distribuidora; "Outra
  // cidade" exige a praça e usa a distribuidora padrão dela.
  const citySelected=String(data.city||'').trim().normalize('NFC');
  const rawRegion=String(data.region||'').trim().toUpperCase();
  if(rawRegion&&!config.regions[rawRegion])throw fail('Selecione a região de atendimento.');
  let city,region,distributorId;
  const listed=Object.values(config.regions).flatMap(item=>item.cities.map(entry=>({region:item,entry}))).find(({entry})=>entry.name===citySelected);
  if(listed){
    if(rawRegion&&rawRegion!==listed.region.id)throw fail('A cidade escolhida não pertence a essa região.');
    city=listed.entry.name;region=listed.region;distributorId=listed.entry.distributor;
  }else if(citySelected===OTHER_CITY){
    if(!rawRegion)throw fail('Selecione a região de atendimento.');
    city=String(data.otherCity||'').trim();
    if(city.length<2||city.length>120||/[<>]/.test(city))throw fail('Informe o nome da sua cidade.');
    region=config.regions[rawRegion];distributorId=region.defaultDistributor;
  }else throw fail('Selecione a cidade da instalação.');
  const effective=resolveSimulationConfig(config,region.id,distributorId);
  const roofType=String(data.roofType||'').trim().toUpperCase();
  if(!ROOF_TYPES[roofType])throw fail('Selecione o tipo de telhado.');
  // Tipo de ligação: vazio ou "Não sei" usa o padrão configurado (bifásica).
  const rawConnection=String(data.connectionType||'').trim().toUpperCase();
  let connectionType=config.connectionType,connectionInformed=false;
  if(rawConnection&&rawConnection!=='NOT_SURE'){
    if(!CONNECTION_TYPES[rawConnection])throw fail('Selecione o tipo de ligação.');
    connectionType=rawConnection;connectionInformed=true;
  }
  const kwh=parseNumber(data.consumptionKwh),bill=parseNumber(data.billAmount);
  let consumptionKwh,billAmount=null,inputMode,publicLightingDeducted=0;
  if(kwh!==null){
    if(!finite(kwh))throw fail('Informe o consumo em kWh apenas com números.');
    consumptionKwh=kwh;inputMode='kwh';
  }else if(bill!==null){
    if(!finite(bill)||bill<=0)throw fail('Informe o valor da conta apenas com números.');
    // A conta inclui a iluminação pública, que não é energia: desconta a estimativa da praça.
    publicLightingDeducted=bill*(effective.publicLightingRate||0);
    billAmount=bill;consumptionKwh=kwhForEnergyCost(bill-publicLightingDeducted,effective.tariffTiers||[{upToKwh:Infinity,tariffPerKwh:effective.tariffPerKwh}]);inputMode='bill';
  }else throw fail('Informe o valor médio da conta de luz ou o consumo médio em kWh.');
  if(consumptionKwh<config.minConsumptionKwh)throw fail(`Para simular, o consumo precisa ser de pelo menos ${config.minConsumptionKwh} kWh por mês. Fale com a equipe para casos menores.`);
  if(consumptionKwh>config.maxConsumptionKwh)throw fail('Consumo acima do limite do simulador. Fale com a equipe para um estudo personalizado.');
  const electricVehicles=validateElectricVehicles(data.electricVehicles,config.ev||loadEvConfig({}));
  if(electricVehicles&&consumptionKwh+electricVehicles.monthlyKwh>config.maxConsumptionKwh)throw fail('Consumo com os veículos acima do limite do simulador. Fale com a equipe para um estudo personalizado.');
  return {name,phone,city,region:region.id,regionLabel:region.label,state:region.state,distributor:distributorId,outsideServiceArea:citySelected===OTHER_CITY,roofType,connectionType,connectionInformed,wantsBattery:data.wantsBattery===true,inputMode,billAmount,publicLightingDeducted,consumptionKwh,electricVehicles};
}

// Carro elétrico (opcional): {count:1..3, kmPerMonth:[km de cada veículo], kwhPer100Km?}.
// Ausente ou {include:false} = sem veículo. km vazio usa o padrão (1.000 km/mês).
// Energia na tomada = km × kWh/100 km ÷ 100 × (1 + perdas de recarga).
function validateElectricVehicles(raw,ev){
  if(raw===undefined||raw===null||raw===false)return null;
  if(typeof raw!=='object'||Array.isArray(raw))throw fail('Dados do carro elétrico inválidos.');
  if(raw.include===false)return null;
  const count=Number(raw.count??(Array.isArray(raw.kmPerMonth)?raw.kmPerMonth.length:1));
  if(!Number.isInteger(count)||count<1||count>ev.maxVehicles)throw fail(`Informe de 1 a ${ev.maxVehicles} carros elétricos.`);
  const list=Array.isArray(raw.kmPerMonth)?raw.kmPerMonth:[raw.kmPerMonth];
  const kmPerMonth=[];
  for(let index=0;index<count;index++){
    // km é inteiro: "1.000" é mil (ponto de milhar), não 1.
    const rawKm=String(list[index]??'').trim();
    const km=parseNumber(/^\d{1,3}(\.\d{3})+$/.test(rawKm)?rawKm.replace(/\./g,''):rawKm);
    if(km===null){kmPerMonth.push(ev.defaultKmPerMonth);continue;}
    if(!finite(km)||km<1||km>ev.maxKmPerMonth)throw fail(`Informe os km rodados por mês de cada carro (até ${num(ev.maxKmPerMonth)} km).`);
    kmPerMonth.push(Math.round(km));
  }
  const informed=parseNumber(raw.kwhPer100Km);
  if(informed!==null&&(!finite(informed)||informed<ev.minKwhPer100Km||informed>ev.maxKwhPer100Km))throw fail(`O consumo do carro deve ficar entre ${ev.minKwhPer100Km} e ${ev.maxKwhPer100Km} kWh/100 km.`);
  const kwhPer100Km=informed??ev.kwhPer100Km;
  const totalKmPerMonth=kmPerMonth.reduce((sum,km)=>sum+km,0);
  const monthlyKwh=totalKmPerMonth*kwhPer100Km/100*(1+ev.chargingLossRate);
  return {count,kmPerMonth,totalKmPerMonth,kwhPer100Km,kwhPer100KmInformed:informed!==null,chargingLossRate:ev.chargingLossRate,monthlyKwh};
}

function roundDown(value,step){return Math.floor(value/step)*step;}
function roundUp(value,step){return Math.ceil(value/step)*step;}

// Preço = kit + lucro + instalação + engenharia (PricingEngine LEGACY, sem imposto sobre o kit)
// e, por cima, o imposto por dentro do preço final, com a mesma fórmula do PricingEngine
// para a base CUSTOMER_PRICE: imposto = base × t / (1 − t), logo preço = base / (1 − t).
function priceForKitCost(kitCostCents,config){
  const legacy=PricingEngine.calculateLegacyPricing({kitCostCents,legacyRates:{...config.legacyRates,taxRateDecimal:0}});
  const baseCents=legacy.price.customerPrice;
  const tax=PricingEngine.calculateTaxAmount({rate:config.taxOnPriceRate,baseCents,base:TAX_BASES.CUSTOMER_PRICE});
  return (baseCents+tax.amountCents)/100;
}

// Economia mensal com o Fio B (Lei 14.300): a parcela simultânea da geração abate o
// consumo direto e não paga Fio B; a energia injetada e compensada paga
// fioBPerKwh por kWh (valor já com a transição da lei e com tributos).
// Com consumptionKwh e faixas de tarifa, a economia é a diferença do custo da energia
// antes e depois da compensação (os kWh compensados saem da faixa mais cara).
function calculateSavings({monthlyGenerationKwh,compensableConsumptionKwh,consumptionKwh},config){
  const compensatedKwh=Math.min(monthlyGenerationKwh,compensableConsumptionKwh);
  const selfConsumedKwh=Math.min(monthlyGenerationKwh*config.simultaneityRate,compensatedKwh);
  const injectedCompensatedKwh=compensatedKwh-selfConsumedKwh;
  const fioBApplied=config.fioBPerKwh>0;
  const fioBMonthlyCost=fioBApplied?injectedCompensatedKwh*config.fioBPerKwh:0;
  const grossMonthlySavings=consumptionKwh!==undefined&&config.tariffTiers
    ?energyCostForKwh(consumptionKwh,config.tariffTiers)-energyCostForKwh(consumptionKwh-compensatedKwh,config.tariffTiers)
    :compensatedKwh*config.tariffPerKwh;
  return {compensatedKwh,selfConsumedKwh,injectedCompensatedKwh,fioBApplied,fioBMonthlyCost,grossMonthlySavings,monthlySavings:grossMonthlySavings-fioBMonthlyCost};
}

// Cálculo puro da simulação a partir de dados já validados. Aceita a
// configuração completa (com praças) ou a já resolvida de uma praça.
// Dimensiona, calcula a economia na conta e a faixa de preço para um consumo mensal.
function sizeSystem(consumptionKwh,connectionType,config){
  const sizing=SolarSizingEngine.calculateSizing({
    monthlyConsumptionKwh:consumptionKwh,
    connectionType,
    hsp:config.hsp,
    monthlyHspProfile:config.monthlyHspProfile,
    performanceRatio:config.performanceRatio,
    modulePowerWp:config.modulePowerWp
  });
  const monthlyGenerationKwh=sizing.estimatedMonthlyGenerationKwh;
  const savings=calculateSavings({monthlyGenerationKwh,compensableConsumptionKwh:sizing.compensableConsumptionKwh,consumptionKwh},config);
  const annualSavings=savings.monthlySavings*12;
  let priceRange=null,paybackYears=null;
  if(config.kitCostPerWpMin!==null&&config.kitCostPerWpMax!==null){
    const minPrice=priceForKitCost(Math.round(sizing.installedDcPowerWp*config.kitCostPerWpMin*100),config);
    const maxPrice=priceForKitCost(Math.round(sizing.installedDcPowerWp*config.kitCostPerWpMax*100),config);
    priceRange={min:roundDown(minPrice,100),max:roundUp(maxPrice,100)};
    if(annualSavings>0)paybackYears={min:priceRange.min/annualSavings,max:priceRange.max/annualSavings};
  }
  const tiers=config.tariffTiers||[{upToKwh:Infinity,tariffPerKwh:config.tariffPerKwh}];
  // Custo da energia na conta depois da compensação (sem disponibilidade nem iluminação pública).
  const energyCostAfter=energyCostForKwh(consumptionKwh,tiers)-savings.monthlySavings;
  return {sizing,monthlyGenerationKwh,savings,monthlySavings:savings.monthlySavings,annualSavings,priceRange,paybackYears,energyCostAfter,
    summary:{consumptionKwh,installedKwp:sizing.installedDcPowerWp/1000,moduleCount:sizing.moduleCount,modulePowerWp:sizing.modulePowerWp,monthlyGenerationKwh,monthlySavings:savings.monthlySavings,priceRange}};
}

// Carro elétrico: compara o sistema só da casa com o sistema da casa + veículos e a
// gasolina que o carro a combustão gastaria com o custo da recarga com energia solar.
// - Gasolina = km ÷ km/L × preço do litro da praça.
// - Recarga na rede, sem solar = quanto a conta de energia sobe com os kWh do carro (por faixa).
// - Recarga com solar = quanto a conta (já com o sistema maior) fica acima da conta com o
//   sistema só da casa: na prática, o Fio B dos kWh do carro (recarga à noite, energia
//   injetada e compensada). Arredondamento de módulos pode zerar esse valor.
// - O acréscimo de investimento (diferença das faixas) se paga com a gasolina que deixa de comprar.
function compareElectricVehicles(input,home,total,config){
  const ev=input.electricVehicles,fuel=config.fuel||null,tiers=config.tariffTiers||[{upToKwh:Infinity,tariffPerKwh:config.tariffPerKwh}];
  const kmPerLiter=config.ev?.combustionKmPerLiter??SIMULATOR_EV_DEFAULTS.combustionKmPerLiter;
  const litersPerMonth=ev.totalKmPerMonth/kmPerLiter;
  const gasolineMonthlyCost=fuel?litersPerMonth*fuel.gasolinePricePerLiter:null;
  const gridChargingMonthlyCost=energyCostForKwh(input.consumptionKwh+ev.monthlyKwh,tiers)-energyCostForKwh(input.consumptionKwh,tiers);
  const solarChargingMonthlyCost=Math.max(0,total.energyCostAfter-home.energyCostAfter);
  const monthlyFuelSavings=gasolineMonthlyCost===null?null:gasolineMonthlyCost-solarChargingMonthlyCost;
  const extraPriceRange=home.priceRange&&total.priceRange?{min:Math.max(0,total.priceRange.min-home.priceRange.min),max:Math.max(0,total.priceRange.max-home.priceRange.max)}:null;
  if(extraPriceRange&&extraPriceRange.max<extraPriceRange.min)[extraPriceRange.min,extraPriceRange.max]=[extraPriceRange.max,extraPriceRange.min];
  const extraPaybackYears=extraPriceRange&&monthlyFuelSavings>0?{min:extraPriceRange.min/(monthlyFuelSavings*12),max:extraPriceRange.max/(monthlyFuelSavings*12)}:null;
  return {
    count:ev.count,kmPerMonth:ev.kmPerMonth,totalKmPerMonth:ev.totalKmPerMonth,kwhPer100Km:ev.kwhPer100Km,kwhPer100KmInformed:ev.kwhPer100KmInformed,
    chargingLossRate:ev.chargingLossRate,monthlyKwh:ev.monthlyKwh,
    homeOnly:home.summary,withVehicles:total.summary,
    extraKwp:total.summary.installedKwp-home.summary.installedKwp,extraModules:total.summary.moduleCount-home.summary.moduleCount,extraPriceRange,
    fuel:{kmPerLiter,litersPerMonth,gasolinePricePerLiter:fuel?.gasolinePricePerLiter??null,date:fuel?.date||'',source:fuel?.source||'',monthlyCost:gasolineMonthlyCost},
    gridChargingMonthlyCost,solarChargingMonthlyCost,monthlyFuelSavings,annualFuelSavings:monthlyFuelSavings===null?null:monthlyFuelSavings*12,extraPaybackYears
  };
}

function simulate(input,fullConfig){
  const config=resolveSimulationConfig(fullConfig,input.region,input.distributor);
  const connectionType=input.connectionType||config.connectionType;
  const ev=input.electricVehicles||null;
  const home=sizeSystem(input.consumptionKwh,connectionType,config);
  const total=ev?sizeSystem(input.consumptionKwh+ev.monthlyKwh,connectionType,config):home;
  const {sizing,monthlyGenerationKwh,savings,monthlySavings,annualSavings,priceRange,paybackYears}=total;
  return {
    inputMode:input.inputMode,
    billAmount:input.billAmount,
    publicLightingDeducted:input.publicLightingDeducted||0,
    consumptionKwh:input.consumptionKwh,
    totalConsumptionKwh:input.consumptionKwh+(ev?ev.monthlyKwh:0),
    electricVehicles:ev?compareElectricVehicles(input,home,total,config):null,
    tariffPerKwh:config.tariffPerKwh,
    region:config.regionId||null,
    regionLabel:config.regionLabel||null,
    distributor:config.distributorId||null,
    distributorName:config.distributorName||null,
    company:config.company?publicCompany(config.company):null,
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
    connectionType:sizing.connectionType,
    connectionInformed:!!input.connectionInformed,
    fioB:{applied:savings.fioBApplied,monthlyCost:savings.fioBMonthlyCost,grossMonthlySavings:savings.grossMonthlySavings,injectedCompensatedKwh:savings.injectedCompensatedKwh,perKwh:config.fioBPerKwh,source:config.fioBSource,simultaneityRate:config.simultaneityRate},
    assumptions:{
      hsp:config.hsp,hspSource:config.hspSource||null,tariffSource:config.tariffSource||null,performanceRatio:config.performanceRatio,connectionType:sizing.connectionType,
      availabilityConsumptionKwh:sizing.availabilityConsumptionKwh,taxOnPriceRate:config.taxOnPriceRate
    }
  };
}

const brl=value=>value.toLocaleString('pt-BR',{style:'currency',currency:'BRL',minimumFractionDigits:0,maximumFractionDigits:0});
const num=(value,digits=0)=>value.toLocaleString('pt-BR',{minimumFractionDigits:digits,maximumFractionDigits:digits});

function summaryLines(input,result){
  const lines=[
    `Cidade: ${input.city}${input.state?'/'+input.state:''}${input.outsideServiceArea?' (fora da lista de cidades)':''}`,
    ...(result.regionLabel?[`Região: ${result.regionLabel}`]:[]),
    result.inputMode==='bill'?`Conta média: ${brl(result.billAmount)} (~${num(result.consumptionKwh)} kWh/mês${result.publicLightingDeducted?`, descontados ${brl(result.publicLightingDeducted)} de iluminação pública`:''})`:`Consumo médio: ${num(result.consumptionKwh)} kWh/mês`,
    `Telhado: ${ROOF_TYPES[result.roofType]}`,
    `Ligação: ${CONNECTION_TYPES[result.connectionType]}${result.connectionInformed?'':' (não informada; considerada bifásica)'}`,
    `Bateria/antiapagão: ${result.wantsBattery?'sim':'não'}`,
    ...evSummaryLines(result.electricVehicles),
    `Sistema estimado${result.electricVehicles?' (casa + carro)':''}: ${num(result.installedKwp,2)} kWp (${result.moduleCount} módulos de ${result.modulePowerWp} W)`,
    `Geração estimada: ${num(result.monthlyGenerationKwh)} kWh/mês`,
    `Economia estimada: ${brl(result.monthlySavings)}/mês (${brl(result.annualSavings)}/ano)${result.fioB.applied?', já descontado o Fio B':''}`
  ];
  if(result.priceRange)lines.push(`Faixa de investimento: ${brl(result.priceRange.min)} a ${brl(result.priceRange.max)}`);
  if(result.paybackYears)lines.push(`Retorno simples: ${num(result.paybackYears.min,1)} a ${num(result.paybackYears.max,1)} anos`);
  return lines;
}

function evSummaryLines(ev){
  if(!ev)return [];
  const home=ev.homeOnly;
  return [
    `Carro elétrico: ${ev.count} ${ev.count>1?'veículos':'veículo'}, ${ev.kmPerMonth.map(km=>num(km)).join(' + ')} km/mês (~${num(ev.monthlyKwh)} kWh/mês com ${num(ev.kwhPer100Km,1)} kWh/100 km${ev.kwhPer100KmInformed?' informado':''} e ${num(ev.chargingLossRate*100)}% de perdas)`,
    `Sistema só da casa: ${num(home.installedKwp,2)} kWp (${home.moduleCount} módulos)${home.priceRange?`, ${brl(home.priceRange.min)} a ${brl(home.priceRange.max)}`:''}`,
    ...(ev.fuel.monthlyCost!==null?[`Gasolina evitada: ~${brl(ev.fuel.monthlyCost)}/mês (${num(ev.fuel.kmPerLiter)} km/L, R$ ${num(ev.fuel.gasolinePricePerLiter,2)}/L); economia com combustível ~${brl(ev.monthlyFuelSavings)}/mês`]:[])
  ];
}

function buildLeadNotes(input,result){
  return ['Simulação pública (estimativa, sujeita a visita técnica).',`Tarifa usada: R$ ${num(result.tariffPerKwh,2)}/kWh${result.distributorName?` (${result.distributorName})`:''}`,...summaryLines(input,result),result.priceRange?null:'Faixa de preço não exibida: custo do kit por Wp não configurado.'].filter(Boolean).join('\n');
}

function publicCompany({brand,unit,legalName,cnpj,whatsappName,identification}){
  return {brand,unit,legalName,cnpj,whatsappName,identification};
}

// Política de privacidade: quem é o controlador dos dados em cada praça.
const escapeHtml=value=>String(value).replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[char]);
function privacyControllersHtml(config){
  const items=config.regionOrder.map(id=>config.regions[id]).map(region=>{
    const c=region.company;
    const who=`<strong>${escapeHtml(c.legalName)}</strong>${c.cnpj?`, CNPJ ${escapeHtml(c.cnpj)}`:''}`;
    const brand=c.legalName!==c.brand?`, que atende com a marca ${escapeHtml(c.brand)}${c.unit?` (${escapeHtml(c.unit)})`:''}`:'';
    return `<li>${escapeHtml(region.label)} (${escapeHtml(region.state)}): ${who}${brand}.</li>`;
  });
  return `<section><h2>Quem é o controlador dos dados</h2><p>No simulador solar (/simular), o controlador dos dados é a empresa que atende a região da instalação escolhida:</p><ul>${items.join('')}</ul></section>`;
}

// Rodapé geral do simulador: cita as unidades das duas praças.
function footerIdentificationText(config){
  return config.regionOrder.map(id=>config.regions[id]).map(region=>`${region.label} (${region.state}): ${region.company.identification}`).join(' · ');
}

function buildWhatsappMessage(input,result,protocol){
  return [`Olá, ${result.company?.whatsappName||'Pórtico Solar'}! Fiz a simulação no site${protocol?` (protocolo ${protocol})`:''} e quero meu orçamento exato.`,`Nome: ${input.name}`,...summaryLines(input,result)].join('\n');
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
    const regions=config.regionOrder.map(id=>config.regions[id]).map(region=>({
      id:region.id,label:region.label,state:region.state,cities:region.cities.map(city=>city.name),
      distributor:config.distributors[region.defaultDistributor].name,tariffPerKwh:config.distributors[region.defaultDistributor].tariffPerKwh,
      priceRangeAvailable:region.kitCostPerWpMin!==null,whatsappAvailable:!!region.whatsappNumber,
      company:publicCompany(region.company),fuel:region.fuel
    }));
    const ev=config.ev;
    return {regions,electricVehicle:{maxVehicles:ev.maxVehicles,defaultKmPerMonth:ev.defaultKmPerMonth,maxKmPerMonth:ev.maxKmPerMonth,kwhPer100Km:ev.kwhPer100Km,minKwhPer100Km:ev.minKwhPer100Km,maxKwhPer100Km:ev.maxKwhPer100Km,chargingLossRate:ev.chargingLossRate,combustionKmPerLiter:ev.combustionKmPerLiter},footer:footerIdentificationText(config),cities:regions.flatMap(region=>region.cities),otherCity:OTHER_CITY,roofTypes:ROOF_TYPES,connectionTypes:CONNECTION_TYPES,
      fioBApplied:Object.values(config.distributors).some(item=>item.fioBPerKwh>0),
      priceRangeAvailable:regions.some(region=>region.priceRangeAvailable),whatsappAvailable:regions.some(region=>region.whatsappAvailable)};
  }
  function submit(data,{ip='unknown'}={}){
    throttle(ip||'unknown');
    const input=validateSimulatorInput(data,config);
    const result=simulate(input,config);
    const responsible=config.regions[input.region].company;
    const {protocol}=leadService.create({
      name:input.name,email:'',phone:input.phone,city:input.city,state:input.state,region:input.regionLabel,company:'portico',
      service:'Simulador solar'+(input.wantsBattery?' + bateria':'')+(input.electricVehicles?' + carro elétrico':''),
      notes:buildLeadNotes(input,result),source:'simulador',privacyAccepted:true
    },{ip,responsibleCompany:responsible.legalName,responsibleCnpj:responsible.cnpj,
      electricVehicleCount:input.electricVehicles?.count||0,electricVehicleKmPerMonth:input.electricVehicles?.totalKmPerMonth||0});
    const message=buildWhatsappMessage(input,result,protocol);
    return {protocol,simulation:result,whatsappUrl:buildWhatsappUrl(config.regions[input.region].whatsappNumber,message),whatsappMessage:message};
  }
  return {submit,publicConfig,config,privacyControllersHtml:()=>privacyControllersHtml(config),footerHtml:()=>escapeHtml(footerIdentificationText(config))};
}

module.exports={validateElectricVehicles,isValidCnpj,formatCnpj,companyIdentification,privacyControllersHtml,ROOF_TYPES,OTHER_CITY,CONNECTION_TYPES,calculateSavings,calculateFioBPerKwh,calculateTariffWithTaxes,energyCostForKwh,kwhForEnergyCost,loadSimulatorConfig,resolveSimulationConfig,validateSimulatorInput,simulate,buildWhatsappMessage,buildWhatsappUrl,buildLeadNotes,createRateLimiter,createSimulatorService,normalizePhone};
