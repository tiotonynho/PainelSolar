const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const Simulator=require('../simulator-service');
const SolarSizingEngine=require('../solar-sizing-engine');
const PricingEngine=require('../pricing-engine');
const {SIMULATOR_DEFAULTS,SIMULATOR_DISTRIBUTORS,SIMULATOR_REGIONS}=require('../pricing-config');
const {createServer}=require('../server');

// SIMULADOR_FIO_B_KWH=0 isola o cálculo de preço; o Fio B tem testes próprios.
// SIMULADOR_ILUMINACAO_PUBLICA_PCT=0 faz a conta inteira virar energia; o desconto tem teste próprio.
const priced={SIMULADOR_KIT_CUSTO_WP_MIN:'2,00',SIMULADOR_KIT_CUSTO_WP_MAX:'2,50',SIMULADOR_FIO_B_KWH:'0',SIMULADOR_ILUMINACAO_PUBLICA_PCT:'0'};
const validInput={name:'Ana Silva',phone:'(48) 99999-1111',city:'Palhoça',roofType:'TILE',billAmount:'460',privacyAccepted:true};
const closeTo=(actual,expected,tolerance=1e-9)=>assert.ok(Math.abs(actual-expected)<=tolerance,`expected ${expected}, got ${actual}`);
// Parâmetros efetivos da praça SC (Celesc), no formato plano usado pelo cálculo.
const sc=config=>Simulator.resolveSimulationConfig(config,'SC','CELESC');
const average=values=>values.reduce((a,b)=>a+b,0)/values.length;
// Tarifas com tributos calculadas "por dentro" (veja o teste das faturas).
// Celesc: ICMS 12% até 150 kWh e 17% acima, PIS/COFINS efetivo 2,5%. Cemig: ICMS 18%, PIS/COFINS 4,1%.
const SC_T12=0.75975/(1-0.025)/(1-0.12),SC_TARIFF=0.75975/(1-0.025)/(1-0.17),MG_TARIFF=0.90329/(1-0.041)/(1-0.18);
const scKwh=energy=>energy<=150*SC_T12?energy/SC_T12:150+(energy-150*SC_T12)/SC_TARIFF;

test('configuração do simulador usa os padrões documentados e aceita variáveis de ambiente',()=>{
  const defaults=Simulator.loadSimulatorConfig({});
  assert.deepEqual(defaults.regionOrder,['SC','MG']);
  closeTo(defaults.distributors.CELESC.tariffPerKwh,SC_TARIFF,1e-12);
  closeTo(defaults.distributors.CEMIG.tariffPerKwh,MG_TARIFF,1e-12);
  assert.equal(defaults.distributors.CELESC.tariffSource,'calculated');
  for(const id of ['SC','MG']){
    assert.equal(defaults.regions[id].kitCostPerWpMin,null);
    assert.equal(defaults.regions[id].whatsappNumber,'');
    closeTo(defaults.regions[id].hsp,average(SIMULATOR_REGIONS[id].monthlyHspProfile));
  }
  const custom=Simulator.loadSimulatorConfig({...priced,SIMULADOR_TARIFA_KWH:'0,98',SIMULADOR_WHATSAPP:'(48) 99999-0000'});
  assert.equal(custom.distributors.CELESC.tariffPerKwh,0.98,'nomes antigos valem para a Celesc');
  closeTo(custom.distributors.CEMIG.tariffPerKwh,MG_TARIFF,1e-12);
  assert.equal(custom.distributors.CELESC.tariffSource,'configured');
  for(const id of ['SC','MG']){
    assert.equal(custom.regions[id].kitCostPerWpMin,2);assert.equal(custom.regions[id].kitCostPerWpMax,2.5);
    assert.equal(custom.regions[id].whatsappNumber,'5548999990000');
  }
  assert.throws(()=>Simulator.loadSimulatorConfig({SIMULADOR_KIT_CUSTO_WP_MIN:'2'}),/juntos/);
  assert.throws(()=>Simulator.loadSimulatorConfig({SIMULADOR_KIT_CUSTO_WP_MIN:'3',SIMULADOR_KIT_CUSTO_WP_MAX:'2'}),/máximo/);
  assert.throws(()=>Simulator.loadSimulatorConfig({SIMULADOR_TARIFA_KWH:'abc'}),/inválida/);
});

test('simulação converte a conta em kWh pela tarifa e usa o SolarSizingEngine e o PricingEngine',()=>{
  const config=Simulator.loadSimulatorConfig(priced);
  const input=Simulator.validateSimulatorInput(validInput,config);
  assert.equal(input.inputMode,'bill');
  closeTo(input.consumptionKwh,scKwh(460));
  assert.equal(input.phone,'48999991111');
  const result=Simulator.simulate(input,config);
  const flat=sc(config);
  const sizing=SolarSizingEngine.calculateSizing({monthlyConsumptionKwh:input.consumptionKwh,connectionType:'BIPHASIC',hsp:flat.hsp,monthlyHspProfile:flat.monthlyHspProfile,performanceRatio:config.performanceRatio,modulePowerWp:config.modulePowerWp});
  assert.equal(result.moduleCount,sizing.moduleCount);
  closeTo(result.installedKwp,sizing.installedDcPowerWp/1000);
  closeTo(result.monthlyGenerationKwh,sizing.estimatedMonthlyGenerationKwh);
  const compensated=Math.min(sizing.estimatedMonthlyGenerationKwh,sizing.compensableConsumptionKwh);
  closeTo(result.monthlySavings,Simulator.energyCostForKwh(input.consumptionKwh,flat.tariffTiers)-Simulator.energyCostForKwh(input.consumptionKwh-compensated,flat.tariffTiers),1e-6);
  closeTo(result.annualSavings,result.monthlySavings*12,1e-6);
  const price=perWp=>PricingEngine.calculateLegacyPricing({kitCostCents:Math.round(sizing.installedDcPowerWp*perWp*100),legacyRates:config.legacyRates}).price.customerPrice/100;
  assert.equal(result.priceRange.min,Math.floor(price(2)/100)*100);
  assert.equal(result.priceRange.max,Math.ceil(price(2.5)/100)*100);
  assert.ok(result.priceRange.max>result.priceRange.min,'preço sempre em faixa');
  closeTo(result.paybackYears.min,result.priceRange.min/result.annualSavings);
  closeTo(result.paybackYears.max,result.priceRange.max/result.annualSavings);
});

test('consumo em kWh tem prioridade e, sem custo por Wp configurado, não há faixa nem payback',()=>{
  const config=Simulator.loadSimulatorConfig({});
  const input=Simulator.validateSimulatorInput({...validInput,billAmount:'460',consumptionKwh:'350'},config);
  assert.equal(input.inputMode,'kwh');assert.equal(input.consumptionKwh,350);
  const result=Simulator.simulate(input,config);
  assert.equal(result.priceRange,null);assert.equal(result.paybackYears,null);
  assert.ok(result.monthlySavings>0);
});

test('validação do simulador rejeita dados incompletos ou suspeitos',()=>{
  const config=Simulator.loadSimulatorConfig({});
  const invalid=[
    [{...validInput,privacyAccepted:false},/Confirme/],
    [{...validInput,privacyAccepted:'true'},/Confirme/],
    [{...validInput,name:'A'},/nome/],
    [{...validInput,phone:'9999'},/WhatsApp/],
    [{...validInput,city:'São Paulo'},/cidade/],
    [{...validInput,city:'Outra',region:'SC',otherCity:''},/cidade/],
    [{...validInput,city:'Outra',otherCity:'Lavras'},/região/],
    [{...validInput,region:'RJ'},/região/],
    [{...validInput,region:'MG'},/não pertence/],
    [{...validInput,roofType:'PALHA'},/telhado/],
    [{...validInput,billAmount:''},/conta/],
    [{...validInput,billAmount:'abc'},/números/],
    [{...validInput,billAmount:'50'},/pelo menos/],
    [{...validInput,billAmount:'',consumptionKwh:'999999'},/limite/],
    [{...validInput,website:'http://spam'},/Não foi possível/]
  ];
  for(const [data,message] of invalid)assert.throws(()=>Simulator.validateSimulatorInput(data,config),message);
  const other=Simulator.validateSimulatorInput({...validInput,city:'Outra',region:'SC',otherCity:'Antônio Carlos'},config);
  assert.equal(other.city,'Antônio Carlos');assert.equal(other.outsideServiceArea,true);assert.equal(other.region,'SC');assert.equal(other.distributor,'CELESC');
  const otherMg=Simulator.validateSimulatorInput({...validInput,city:'Outra',region:'mg',otherCity:'Lavras'},config);
  assert.equal(otherMg.region,'MG');assert.equal(otherMg.state,'MG');assert.equal(otherMg.distributor,'CEMIG');
  const listed=Simulator.validateSimulatorInput({...validInput,city:'São José',region:'SC'},config);
  assert.equal(listed.outsideServiceArea,false);assert.equal(listed.region,'SC');
  assert.equal(Simulator.validateSimulatorInput({...validInput,phone:'+55 48 99999-1111'},config).phone,'48999991111');
});

test('mensagem do WhatsApp resume a simulação e o link só existe com número configurado',()=>{
  const config=Simulator.loadSimulatorConfig(priced);
  const input=Simulator.validateSimulatorInput({...validInput,wantsBattery:true},config);
  const result=Simulator.simulate(input,config);
  const message=Simulator.buildWhatsappMessage(input,result,'PS-2026-ABC123');
  for(const part of ['PS-2026-ABC123','Ana Silva','Palhoça','kWp','Faixa de investimento','Bateria/antiapagão: sim'])assert.ok(message.includes(part),part);
  assert.equal(Simulator.buildWhatsappUrl('',message),null);
  const url=Simulator.buildWhatsappUrl('5548999990000',message);
  assert.ok(url.startsWith('https://wa.me/5548999990000?text='));
  assert.equal(decodeURIComponent(url.split('text=')[1]),message);
});

test('rota pública do simulador salva lead com origem "simulador", aplica limite por IP e aparece no painel',async t=>{
  const dir=path.join(__dirname,'tmp','simulator-'+crypto.randomUUID());fs.mkdirSync(dir,{recursive:true});
  const simulatorConfig=Simulator.loadSimulatorConfig({...priced,SIMULADOR_WHATSAPP:'48999990000'},{rateLimitPerIp:4});
  const server=createServer({dataDir:dir,simulatorConfig});await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(async()=>{await new Promise(r=>server.close(r));fs.rmSync(dir,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+server.address().port;
  async function request(route,method='GET',data,cookie=''){
    const response=await fetch(base+route,{method,headers:{'Content-Type':'application/json',cookie},body:data?JSON.stringify(data):undefined});
    const type=response.headers.get('content-type')||'';
    return {status:response.status,data:type.includes('json')?await response.json():await response.text(),cookie:response.headers.get('set-cookie')?.split(';')[0]};
  }

  const page=await request('/simular');
  assert.equal(page.status,200);assert.match(page.data,/Simulador solar/);assert.match(page.data,/Política de privacidade/);
  assert.equal((await request('/simulador.js')).status,200);
  const config=await request('/api/public/simulador/config');
  assert.deepEqual(config.data.regions.map(region=>region.id),['SC','MG']);
  assert.deepEqual(config.data.regions[0].cities,['Florianópolis','São José','Biguaçu','Palhoça']);
  assert.ok(config.data.regions[1].cities.includes('Alfenas'));
  assert.equal(config.data.regions[1].distributor,'Cemig');
  assert.equal(config.data.priceRangeAvailable,true);assert.equal(config.data.whatsappAvailable,true);

  const created=await request('/api/public/simulador','POST',{...validInput,wantsBattery:true});
  assert.equal(created.status,201);
  assert.match(created.data.protocol,/^PS-/);
  assert.equal(created.data.simulation.moduleCount>0,true);
  assert.ok(created.data.simulation.priceRange.min<created.data.simulation.priceRange.max);
  assert.ok(created.data.whatsappUrl.startsWith('https://wa.me/5548999990000?text='));
  assert.ok(decodeURIComponent(created.data.whatsappUrl).includes(created.data.protocol));

  assert.equal((await request('/api/public/simulador','POST',{...validInput,privacyAccepted:false})).status,400);
  const invalid=await request('/api/public/simulador','POST',{...validInput,phone:'123'});
  assert.equal(invalid.status,400);assert.match(invalid.data.error,/WhatsApp/);
  assert.equal((await request('/api/public/simulador','POST',validInput)).status,201);
  const limited=await request('/api/public/simulador','POST',validInput);
  assert.equal(limited.status,429);assert.match(limited.data.error,/Aguarde/);

  const admin=(await request('/api/auth/setup','POST',{name:'Admin',email:'admin@example.com',password:'admin-password-123'})).cookie;
  const leads=await request('/api/admin/leads','GET',null,admin);
  assert.equal(leads.status,200);assert.equal(leads.data.total,2);
  const lead=leads.data.items.find(item=>item.protocol===created.data.protocol);
  assert.equal(lead.source,'simulador');assert.equal(lead.company,'portico');
  assert.equal(lead.phone,'48999991111');assert.equal(lead.email,'');assert.equal(lead.city,'Palhoça');assert.equal(lead.state,'SC');assert.equal(lead.region,'Grande Florianópolis');
  assert.match(lead.service,/Simulador solar \+ bateria/);
  assert.match(lead.notes,/kWp/);assert.match(lead.notes,/Faixa de investimento/);
});

test('lead sem e-mail continua exigindo WhatsApp válido',async t=>{
  const dir=path.join(__dirname,'tmp','simulator-lead-'+crypto.randomUUID());fs.mkdirSync(dir,{recursive:true});
  const server=createServer({dataDir:dir,simulatorConfig:Simulator.loadSimulatorConfig({})});await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(async()=>{await new Promise(r=>server.close(r));fs.rmSync(dir,{recursive:true,force:true});});
  const post=data=>fetch('http://127.0.0.1:'+server.address().port+'/api/leads',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)}).then(r=>r.status);
  assert.equal(await post({name:'Sem Contato',city:'Biguaçu',company:'portico'}),400);
  assert.equal(await post({name:'Sem Contato',phone:'123',city:'Biguaçu',company:'portico'}),400);
  assert.equal(await post({name:'Só WhatsApp',phone:'(48) 98888-7777',city:'Biguaçu',company:'portico'}),201);
});

test('SIMULADOR_IMPOSTO_PCT incide por dentro do preço final só no simulador',()=>{
  const base=Simulator.loadSimulatorConfig(priced);
  const taxed=Simulator.loadSimulatorConfig({...priced,SIMULADOR_IMPOSTO_PCT:'8'});
  assert.equal(base.regions.SC.taxOnPriceRate,0);assert.equal(taxed.regions.SC.taxOnPriceRate,0.08);assert.equal(taxed.regions.MG.taxOnPriceRate,0.08);
  assert.equal(taxed.legacyRates.taxRateDecimal,0,'não há imposto sobre o kit');
  assert.equal(SIMULATOR_DEFAULTS.legacyRates.taxRateDecimal,0,'padrão compartilhado não é alterado');
  assert.throws(()=>Simulator.loadSimulatorConfig({SIMULADOR_IMPOSTO_PCT:'100'}),/menor que 100/);
  const input=Simulator.validateSimulatorInput(validInput,base);
  const withoutTax=Simulator.simulate(input,base),withTax=Simulator.simulate(input,taxed);
  const kitWp=withTax.installedKwp*1000;
  const before=PricingEngine.calculateLegacyPricing({kitCostCents:Math.round(kitWp*2*100),legacyRates:{...taxed.legacyRates,taxRateDecimal:0}}).price.customerPrice;
  const expected=Math.round(before*0.08/0.92)+before;
  assert.equal(withTax.priceRange.min,Math.floor(expected/100/100)*100);
  closeTo(expected/100,before/100/0.92,0.01);
  assert.ok(withTax.priceRange.min>withoutTax.priceRange.min);
});

test('economia desconta o Fio B só da energia injetada e compensada',()=>{
  const config=Simulator.loadSimulatorConfig({...priced,SIMULADOR_FIO_B_KWH:'0,20'});
  assert.equal(config.simultaneityRate,0.3);assert.equal(sc(config).fioBPerKwh,0.2);assert.equal(sc(config).fioBSource,'configured');
  const savings=Simulator.calculateSavings({monthlyGenerationKwh:400,compensableConsumptionKwh:380},sc(config));
  assert.equal(savings.compensatedKwh,380);
  assert.equal(savings.selfConsumedKwh,120);
  closeTo(savings.injectedCompensatedKwh,260);
  closeTo(savings.fioBMonthlyCost,260*0.2);
  closeTo(savings.monthlySavings,380*SC_TARIFF-260*0.2,1e-9);
  const noFioB=Simulator.calculateSavings({monthlyGenerationKwh:400,compensableConsumptionKwh:380},sc(Simulator.loadSimulatorConfig({SIMULADOR_FIO_B_KWH:'0'})));
  assert.equal(noFioB.fioBApplied,false);closeTo(noFioB.monthlySavings,380*SC_TARIFF);
  const custom=Simulator.loadSimulatorConfig({SIMULADOR_FIO_B_KWH:'0.2',SIMULADOR_SIMULTANEIDADE_PCT:'50'});
  closeTo(Simulator.calculateSavings({monthlyGenerationKwh:400,compensableConsumptionKwh:380},sc(custom)).fioBMonthlyCost,(380-200)*0.2);
  const input=Simulator.validateSimulatorInput(validInput,config);
  const result=Simulator.simulate(input,config),plain=Simulator.simulate(input,Simulator.loadSimulatorConfig(priced));
  assert.equal(result.fioB.applied,true);
  assert.ok(result.monthlySavings<plain.monthlySavings);
  assert.ok(result.paybackYears.min>plain.paybackYears.min,'payback mais realista com Fio B');
  assert.match(Simulator.buildWhatsappMessage(input,result,'PS-1'),/descontado o Fio B/);
});

test('tipo de ligação informado muda a disponibilidade; "Não sei" usa bifásica',()=>{
  const config=Simulator.loadSimulatorConfig({});
  const run=connectionType=>Simulator.simulate(Simulator.validateSimulatorInput({...validInput,connectionType},config),config);
  assert.equal(run('MONOPHASIC').assumptions.availabilityConsumptionKwh,30);
  assert.equal(run('BIPHASIC').assumptions.availabilityConsumptionKwh,50);
  assert.equal(run('TRIPHASIC').assumptions.availabilityConsumptionKwh,100);
  const unknown=run('NOT_SURE');
  assert.equal(unknown.connectionType,'BIPHASIC');assert.equal(unknown.connectionInformed,false);
  assert.equal(run(undefined).connectionType,'BIPHASIC');
  assert.throws(()=>Simulator.validateSimulatorInput({...validInput,connectionType:'QUADRIFASICA'},config),/ligação/);
  assert.ok(run('MONOPHASIC').monthlySavings>run('TRIPHASIC').monthlySavings);
});

test('Fio B padrão vem da REH ANEEL 3.602/2026 (Celesc) com o fator de tributos da tarifa',()=>{
  const full=Simulator.loadSimulatorConfig({}),config=sc(full);
  assert.equal(config.tusdB1PerMwh,414.04);assert.equal(config.tusdCompensatedRate,0.7595);assert.equal(config.tariffWithoutTaxesPerKwh,0.75975);
  assert.equal(config.fioBSource,'calculated');
  const withoutTaxes=414.04*(1-0.7595)/1000;
  closeTo(withoutTaxes,0.0996,0.0001);
  closeTo(config.fioBPerKwh,withoutTaxes*SC_TARIFF/0.75975,1e-12);
  closeTo(config.fioBPerKwh,0.1230,0.0001);
  assert.equal(config.fioBChargeRate,undefined,'sem percentual separado: a Tabela 4 já inclui a transição');
  const y2026=sc(Simulator.loadSimulatorConfig({SIMULADOR_CELESC_TUSD_COMPENSADA_PCT:'80,76'}));
  closeTo(y2026.fioBPerKwh,414.04*(1-0.8076)/1000*SC_TARIFF/0.75975,1e-12);
  const otherTariff=sc(Simulator.loadSimulatorConfig({SIMULADOR_TARIFA_KWH:'1.00'}));
  closeTo(otherTariff.fioBPerKwh,withoutTaxes*1/0.75975,1e-12);
  assert.equal(sc(Simulator.loadSimulatorConfig({SIMULADOR_FIO_B_KWH:'0,15'})).fioBPerKwh,0.15);
  assert.throws(()=>Simulator.loadSimulatorConfig({SIMULADOR_TARIFA_SEM_TRIBUTOS_KWH:'0'}),/SEM_TRIBUTOS/);
  const input=Simulator.validateSimulatorInput(validInput,full);
  const result=Simulator.simulate(input,full);
  assert.equal(result.fioB.applied,true);
  closeTo(result.fioB.monthlyCost,result.fioB.injectedCompensatedKwh*config.fioBPerKwh);
});

const mgInput={...validInput,phone:'(35) 99999-2222',city:'Alfenas'};

test('praça MG: cidades do Sul de Minas usam a Cemig, a irradiação de Alfenas e o WhatsApp da praça',()=>{
  const config=Simulator.loadSimulatorConfig({...priced,SIMULADOR_FIO_B_KWH:'',SIMULADOR_WHATSAPP:'48991601152',SIMULADOR_MG_WHATSAPP:'35984092508'});
  assert.equal(config.regions.SC.whatsappNumber,'5548991601152');
  assert.equal(config.regions.MG.whatsappNumber,'5535984092508');
  for(const city of ['Alfenas','Machado','Paraguaçu','Areado','Alterosa','Fama','Campos Gerais','Serrania','Divisa Nova','Poço Fundo','Três Pontas','Varginha','Campo do Meio','Carmo do Rio Claro']){
    const input=Simulator.validateSimulatorInput({...mgInput,city},config);
    assert.equal(input.region,'MG',city);assert.equal(input.state,'MG');assert.equal(input.distributor,'CEMIG');
  }
  const input=Simulator.validateSimulatorInput(mgInput,config);
  closeTo(input.consumptionKwh,460/MG_TARIFF);
  const result=Simulator.simulate(input,config),flat=Simulator.resolveSimulationConfig(config,'MG','CEMIG');
  assert.equal(result.distributorName,'Cemig');assert.equal(result.regionLabel,'Sul de Minas');closeTo(result.tariffPerKwh,MG_TARIFF);
  closeTo(result.assumptions.hsp,average([5.18,5.61,5.09,5.19,4.82,4.67,4.98,5.70,5.38,5.33,4.94,5.13]));
  const sizing=SolarSizingEngine.calculateSizing({monthlyConsumptionKwh:input.consumptionKwh,connectionType:'BIPHASIC',hsp:flat.hsp,monthlyHspProfile:flat.monthlyHspProfile,performanceRatio:0.74,modulePowerWp:550});
  assert.equal(result.moduleCount,sizing.moduleCount);
  closeTo(result.fioB.perKwh,593.08/1000*(1-0.6608)*MG_TARIFF/0.90329,1e-12);
  const message=Simulator.buildWhatsappMessage(input,result,'PS-1');
  assert.match(message,/Cidade: Alfenas\/MG/);assert.match(message,/Região: Sul de Minas/);
  assert.match(Simulator.buildLeadNotes(input,result),/Tarifa usada: R\$ 1,15\/kWh \(Cemig\)/);
});

test('Cemig: TUSD compensada vem da REH 3.589/2026 (Fio B ÷ TUSD × transição) e a Celesc confere com a Tabela 4',()=>{
  const celescShare=132.790301229/414.04,cemigShare=268.192959076/593.08;
  closeTo(1-0.60*celescShare,0.8076,0.00005);closeTo(1-0.75*celescShare,SIMULATOR_DISTRIBUTORS.CELESC.tusdCompensatedRate,0.00005);
  closeTo(1-0.75*cemigShare,SIMULATOR_DISTRIBUTORS.CEMIG.tusdCompensatedRate,0.00005);
  const cemig=SIMULATOR_DISTRIBUTORS.CEMIG;
  closeTo(cemig.tariffWithoutTaxesPerKwh,(cemig.tusdB1PerMwh+cemig.teB1PerMwh)/1000,1e-9);
  const config=Simulator.loadSimulatorConfig({SIMULADOR_CEMIG_TUSD_COMPENSADA_PCT:'72,87',SIMULADOR_CEMIG_TARIFA_KWH:'1,20'});
  assert.equal(config.distributors.CEMIG.tusdCompensatedRate,0.7287);assert.equal(config.distributors.CEMIG.tariffPerKwh,1.2);
  assert.equal(config.distributors.CELESC.tusdCompensatedRate,0.7595,'Celesc não muda');
});

test('kit, imposto, HSP e lista de cidades podem ser trocados por praça',()=>{
  const config=Simulator.loadSimulatorConfig({...priced,SIMULADOR_IMPOSTO_PCT:'8',SIMULADOR_MG_KIT_CUSTO_WP_MIN:'1,80',SIMULADOR_MG_KIT_CUSTO_WP_MAX:'3',SIMULADOR_MG_IMPOSTO_PCT:'6',SIMULADOR_SC_HSP:'4,2',SIMULADOR_MG_CIDADES:'Alfenas, Machado, Poços de Caldas=DMED'});
  assert.equal(config.regions.SC.kitCostPerWpMin,2);assert.equal(config.regions.SC.taxOnPriceRate,0.08);assert.equal(config.regions.SC.hsp,4.2);
  assert.equal(config.regions.MG.kitCostPerWpMin,1.8);assert.equal(config.regions.MG.kitCostPerWpMax,3);assert.equal(config.regions.MG.taxOnPriceRate,0.06);
  assert.deepEqual(config.regions.MG.cities.map(city=>city.name),['Alfenas','Machado','Poços de Caldas']);
  const pocos=Simulator.validateSimulatorInput({...mgInput,city:'Poços de Caldas'},config);
  assert.equal(pocos.distributor,'DMED');
  assert.throws(()=>Simulator.validateSimulatorInput({...mgInput,city:'Varginha'},config),/cidade/);
  assert.throws(()=>Simulator.loadSimulatorConfig({SIMULADOR_MG_KIT_CUSTO_WP_MIN:'2'}),/SIMULADOR_MG_KIT_CUSTO_WP_MIN e SIMULADOR_MG_KIT_CUSTO_WP_MAX juntos/);
  assert.throws(()=>Simulator.loadSimulatorConfig({SIMULADOR_MG_CIDADES:'Alfenas=LIGHT'}),/LIGHT não cadastrada/);
  assert.throws(()=>Simulator.loadSimulatorConfig({SIMULADOR_MG_CIDADES:'Palhoça'}),/repetida/);
});

test('rota pública grava lead de MG com cidade, UF e praça e usa o WhatsApp da praça',async t=>{
  const dir=path.join(__dirname,'tmp','simulator-mg-'+crypto.randomUUID());fs.mkdirSync(dir,{recursive:true});
  const simulatorConfig=Simulator.loadSimulatorConfig({...priced,SIMULADOR_WHATSAPP:'48991601152',SIMULADOR_MG_WHATSAPP:'35984092508'});
  const server=createServer({dataDir:dir,simulatorConfig});await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(async()=>{await new Promise(r=>server.close(r));fs.rmSync(dir,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+server.address().port;
  const post=data=>fetch(base+'/api/public/simulador',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)}).then(async r=>({status:r.status,data:await r.json()}));
  const mg=await post({...mgInput,region:'MG'});
  assert.equal(mg.status,201);
  assert.ok(mg.data.whatsappUrl.startsWith('https://wa.me/5535984092508?text='));
  assert.equal(mg.data.simulation.distributorName,'Cemig');
  const other=await post({...mgInput,city:'Outra',region:'MG',otherCity:'Lavras'});
  assert.equal(other.status,201);
  const scLead=await post(validInput);
  assert.ok(scLead.data.whatsappUrl.startsWith('https://wa.me/5548991601152?text='));
  const admin=(await fetch(base+'/api/auth/setup',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:'Admin',email:'admin@example.com',password:'admin-password-123'})})).headers.get('set-cookie').split(';')[0];
  const leads=await fetch(base+'/api/admin/leads?pageSize=10',{headers:{cookie:admin}}).then(r=>r.json());
  const byProtocol=protocol=>leads.items.find(item=>item.protocol===protocol);
  const alfenas=byProtocol(mg.data.protocol),lavras=byProtocol(other.data.protocol);
  assert.equal(alfenas.city,'Alfenas');assert.equal(alfenas.state,'MG');assert.equal(alfenas.region,'Sul de Minas');
  assert.match(alfenas.notes,/Região: Sul de Minas/);assert.match(alfenas.notes,/Cemig/);
  assert.equal(lavras.city,'Lavras');assert.equal(lavras.state,'MG');assert.equal(lavras.region,'Sul de Minas');
  assert.equal(byProtocol(scLead.data.protocol).region,'Grande Florianópolis');
  const search=await fetch(base+'/api/admin/leads?q=Sul%20de%20Minas',{headers:{cookie:admin}}).then(r=>r.json());
  assert.equal(search.total,2);
});

test('tarifa com tributos "por dentro" reproduz as faturas reais e respeita valor fixo',()=>{
  const tariff=(base,icms,pisCofins)=>Simulator.calculateTariffWithTaxes({tariffWithoutTaxesPerKwh:base,icmsRate:icms,pisCofinsRate:pisCofins});
  // Cemig set/2026 (bandeira amarela): 0,92214 sem tributos, ICMS 18%, PIS 0,73% + COFINS 3,37% → 1,17263918.
  closeTo(tariff(0.92214,0.18,0.0073+0.0337),1.17263918,1e-6);
  closeTo(Simulator.loadSimulatorConfig({}).distributors.CEMIG.tariffPerKwh,1.14867,0.00001);
  // Celesc residencial (bandeira verde, 833 kWh), PIS 0,11% + COFINS 0,53%:
  // 150 kWh a ICMS 12% → TE 0,395467, TUSD 0,473533; 683 kWh a ICMS 17% → TE 0,419195, TUSD 0,502050.
  closeTo(tariff(0.34571,0.12,0.0064),0.395467,0.0001);closeTo(tariff(0.41404,0.12,0.0064),0.473533,0.0001);
  closeTo(tariff(0.34571,0.17,0.0064),0.419195,0.0001);closeTo(tariff(0.41404,0.17,0.0064),0.502050,0.0001);
  const residential=Simulator.loadSimulatorConfig({SIMULADOR_CELESC_PIS_COFINS_PCT:'0,64'}).distributors.CELESC;
  closeTo(Simulator.energyCostForKwh(833,residential.tariffTiers),759.56,0.05);
  // Celesc rural dez/2026: ICMS 12%, PIS 0,44% + COFINS 2,03% → 0,885228.
  closeTo(tariff(0.75975,0.12,0.0247),0.885228,0.0001);
  const celesc=Simulator.loadSimulatorConfig({}).distributors.CELESC;
  assert.equal(celesc.pisCofinsRate,0.025);assert.equal(celesc.icmsRate,0.17);
  assert.deepEqual(celesc.tariffTiers.map(tier=>tier.upToKwh),[150,Infinity]);
  closeTo(celesc.tariffTiers[0].tariffPerKwh,SC_T12,1e-12);closeTo(celesc.tariffTiers[1].tariffPerKwh,SC_TARIFF,1e-12);
  closeTo(celesc.tariffPerKwh,SC_TARIFF,1e-12,'tarifa de referência é a da faixa de 17%');
  const flatIcms=Simulator.loadSimulatorConfig({SIMULADOR_CELESC_ICMS_FAIXA_KWH:'0'}).distributors.CELESC;
  assert.equal(flatIcms.tariffTiers.length,1);
  const custom=Simulator.loadSimulatorConfig({SIMULADOR_CEMIG_TARIFA_KWH:'1,20'});
  assert.equal(custom.distributors.CEMIG.tariffPerKwh,1.2);
  closeTo(custom.distributors.CEMIG.fioBPerKwh,593.08/1000*(1-0.6608)*1.2/0.90329,1e-12);
});

test('faixas de ICMS: conversão da conta em kWh e economia tiram os kWh compensados da faixa mais cara',()=>{
  const tiers=[{upToKwh:150,tariffPerKwh:0.8},{upToKwh:Infinity,tariffPerKwh:1}];
  assert.equal(Simulator.energyCostForKwh(100,tiers),80);
  assert.equal(Simulator.energyCostForKwh(400,tiers),370);
  assert.equal(Simulator.kwhForEnergyCost(80,tiers),100);
  assert.equal(Simulator.kwhForEnergyCost(370,tiers),400);
  const config={tariffPerKwh:1,tariffTiers:tiers,simultaneityRate:0,fioBPerKwh:0};
  const savings=Simulator.calculateSavings({monthlyGenerationKwh:300,compensableConsumptionKwh:350,consumptionKwh:400},config);
  closeTo(savings.grossMonthlySavings,370-80,1e-9,'250 kWh a 1,00 e 50 kWh a 0,80');
});

test('iluminação pública: 15% da conta descontados por padrão, configurável por praça',()=>{
  const config=Simulator.loadSimulatorConfig({SIMULADOR_MG_ILUMINACAO_PUBLICA_PCT:'10'});
  assert.equal(config.regions.SC.publicLightingRate,0.15);assert.equal(config.regions.MG.publicLightingRate,0.1);
  const scInput=Simulator.validateSimulatorInput({...validInput,billAmount:'500'},config);
  closeTo(scInput.publicLightingDeducted,75);closeTo(scInput.consumptionKwh,scKwh(425));
  const mg=Simulator.validateSimulatorInput({...validInput,city:'Alfenas',billAmount:'500'},config);
  closeTo(mg.consumptionKwh,450/MG_TARIFF);closeTo(mg.publicLightingDeducted,50);
  assert.match(Simulator.buildLeadNotes(mg,Simulator.simulate(mg,config)),/descontados R\$\s?50 de iluminação pública/);
  const kwh=Simulator.validateSimulatorInput({...validInput,city:'Alfenas',billAmount:'',consumptionKwh:'300'},config);
  assert.equal(kwh.consumptionKwh,300,'consumo em kWh não é afetado');assert.equal(kwh.publicLightingDeducted,0);
  assert.equal(Simulator.loadSimulatorConfig({SIMULADOR_ILUMINACAO_PUBLICA_PCT:'0'}).regions.MG.publicLightingRate,0);
  assert.throws(()=>Simulator.loadSimulatorConfig({SIMULADOR_SC_ILUMINACAO_PUBLICA_PCT:'100'}),/menor que 100/);
});

test('empresa por praça: SC é a Pórtico operada pela GoTex IT Ltda, com CNPJ válido; MG é a Pórtico, sem CNPJ',()=>{
  assert.equal(Simulator.isValidCnpj('60.553.533/0001-22'),true);
  assert.equal(Simulator.isValidCnpj('60553533000122'),true);
  for(const wrong of ['60.553.533/0001-23','60.553.533/0001-12','60.553.534/0001-22','11.111.111/1111-11','6055353300012'])assert.equal(Simulator.isValidCnpj(wrong),false,wrong);
  const config=Simulator.loadSimulatorConfig({});
  const scCompany=config.regions.SC.company,mgCompany=config.regions.MG.company;
  assert.equal(scCompany.identification,'Pórtico Solar Energy, unidade SC, operada por GoTex IT Ltda, CNPJ 60.553.533/0001-22');
  assert.equal(scCompany.legalName,'GoTex IT Ltda');
  assert.equal(mgCompany.identification,'Pórtico Solar Energy');
  assert.equal(mgCompany.cnpj,'');
  // CNPJ configurável, normalizado e conferido pelos dígitos verificadores.
  assert.equal(Simulator.loadSimulatorConfig({SIMULADOR_MG_EMPRESA_CNPJ:'60553533000122'}).regions.MG.company.identification,'Pórtico Solar Energy, CNPJ 60.553.533/0001-22');
  assert.throws(()=>Simulator.loadSimulatorConfig({SIMULADOR_SC_EMPRESA_CNPJ:'60.553.533/0001-23'}),/CNPJ inválido/);
  // Marca operada por outra empresa exige CNPJ (transparência do CDC).
  assert.throws(()=>Simulator.loadSimulatorConfig({SIMULADOR_MG_EMPRESA_RAZAO_SOCIAL:'Outra Empresa Ltda'}),/Configure SIMULADOR_MG_EMPRESA_CNPJ/);
  assert.equal(Simulator.loadSimulatorConfig({SIMULADOR_SC_EMPRESA_CNPJ:'',SIMULADOR_MG_EMPRESA_CNPJ:''}).regions.SC.company.cnpj,'60.553.533/0001-22','vazia mantém o padrão');
  const renamed=Simulator.loadSimulatorConfig({SIMULADOR_SC_EMPRESA_RAZAO_SOCIAL:'Outra Empresa Ltda',SIMULADOR_SC_EMPRESA_NOME_WHATSAPP:'Pórtico SC'});
  assert.equal(renamed.regions.SC.company.identification,'Pórtico Solar Energy, unidade SC, operada por Outra Empresa Ltda, CNPJ 60.553.533/0001-22');
  // Resultado e mensagem do WhatsApp identificam a empresa da praça.
  const scInput=Simulator.validateSimulatorInput(validInput,config),scResult=Simulator.simulate(scInput,config);
  assert.equal(scResult.company.identification,scCompany.identification);
  assert.ok(Simulator.buildWhatsappMessage(scInput,scResult,'PS-1').startsWith('Olá, Pórtico Solar, unidade SC (GoTex IT)! Fiz a simulação'));
  const mgInput=Simulator.validateSimulatorInput({...validInput,city:'Alfenas'},config),mgResult=Simulator.simulate(mgInput,config);
  assert.equal(mgResult.company.legalName,'Pórtico Solar Energy');
  assert.ok(Simulator.buildWhatsappMessage(mgInput,mgResult,'PS-2').startsWith('Olá, Pórtico Solar! Fiz a simulação'));
});

test('rota pública grava a empresa responsável no lead e identifica as empresas no simulador e na privacidade',async t=>{
  const dir=path.join(__dirname,'tmp','simulator-company-'+crypto.randomUUID());fs.mkdirSync(dir,{recursive:true});
  const server=createServer({dataDir:dir,simulatorConfig:Simulator.loadSimulatorConfig(priced)});await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(async()=>{await new Promise(r=>server.close(r));fs.rmSync(dir,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+server.address().port;
  const post=(route,data)=>fetch(base+route,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)}).then(async r=>({status:r.status,data:await r.json()}));
  const sc=await post('/api/public/simulador',validInput),mg=await post('/api/public/simulador',{...validInput,city:'Alfenas'});
  assert.equal(sc.status,201);assert.equal(mg.status,201);
  assert.equal(sc.data.simulation.company.identification,'Pórtico Solar Energy, unidade SC, operada por GoTex IT Ltda, CNPJ 60.553.533/0001-22');
  assert.match(sc.data.whatsappMessage,/^Olá, Pórtico Solar, unidade SC \(GoTex IT\)!/);
  // O formulário público do portal não escolhe a empresa responsável.
  const portal=await post('/api/leads',{name:'Bia',email:'bia@example.com',city:'Florianópolis',company:'portico',responsibleCompany:'Falsa Ltda',responsibleCnpj:'00.000.000/0000-00'});
  assert.equal(portal.status,201);
  const admin=(await fetch(base+'/api/auth/setup',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:'Admin',email:'admin@example.com',password:'admin-password-123'})})).headers.get('set-cookie').split(';')[0];
  const leads=(await fetch(base+'/api/admin/leads?pageSize=10',{headers:{cookie:admin}}).then(r=>r.json())).items;
  const byProtocol=protocol=>leads.find(item=>item.protocol===protocol);
  assert.equal(byProtocol(sc.data.protocol).responsibleCompany,'GoTex IT Ltda');
  assert.equal(byProtocol(sc.data.protocol).responsibleCnpj,'60.553.533/0001-22');
  assert.equal(byProtocol(sc.data.protocol).company,'portico');
  assert.equal(byProtocol(mg.data.protocol).responsibleCompany,'Pórtico Solar Energy');
  assert.equal(byProtocol(mg.data.protocol).responsibleCnpj,'');
  assert.equal(byProtocol(portal.data.protocol).responsibleCompany,'');
  const config=await fetch(base+'/api/public/simulador/config').then(r=>r.json());
  assert.equal(config.regions.find(region=>region.id==='SC').company.legalName,'GoTex IT Ltda');
  assert.equal(config.footer,'Grande Florianópolis (SC): Pórtico Solar Energy, unidade SC, operada por GoTex IT Ltda, CNPJ 60.553.533/0001-22 · Sul de Minas (MG): Pórtico Solar Energy');
  const page=await fetch(base+'/simular').then(r=>r.text());
  assert.ok(page.includes('operada por GoTex IT Ltda, CNPJ 60.553.533/0001-22'));assert.ok(!page.includes('<!--SIMULADOR_EMPRESAS-->'));
  const privacy=await fetch(base+'/privacidade').then(r=>r.text());
  assert.match(privacy,/Quem é o controlador dos dados/);
  assert.match(privacy,/Grande Florianópolis \(SC\): <strong>GoTex IT Ltda<\/strong>, CNPJ 60\.553\.533\/0001-22/);
  assert.match(privacy,/Sul de Minas \(MG\): <strong>Pórtico Solar Energy<\/strong>\./);
});

// ---- Carro elétrico ----
const {SIMULATOR_EV_DEFAULTS}=require('../pricing-config');
const evInput={...validInput,electricVehicles:{count:1,kmPerMonth:['1.000']}};

test('carro elétrico: padrões documentados (16 kWh/100 km, 10% de perdas, 11 km/L, gasolina ANP por praça) e variáveis SIMULADOR_VE_*',()=>{
  const config=Simulator.loadSimulatorConfig({});
  assert.deepEqual({km:config.ev.defaultKmPerMonth,kwh:config.ev.kwhPer100Km,loss:config.ev.chargingLossRate,kmL:config.ev.combustionKmPerLiter,max:config.ev.maxVehicles},{km:1000,kwh:16,loss:0.10,kmL:11,max:3});
  assert.equal(SIMULATOR_EV_DEFAULTS.kwhPer100Km,16);
  assert.equal(config.regions.SC.fuel.gasolinePricePerLiter,6.31);assert.equal(config.regions.MG.fuel.gasolinePricePerLiter,6.37);
  assert.match(config.regions.SC.fuel.source,/ANP/);assert.match(config.regions.SC.fuel.date,/2026/);
  const custom=Simulator.loadSimulatorConfig({SIMULADOR_VE_KM_MES:'1500',SIMULADOR_VE_CONSUMO_KWH_100KM:'14,5',SIMULADOR_VE_PERDAS_RECARGA_PCT:'0',SIMULADOR_VE_KM_POR_LITRO:'12',SIMULADOR_SC_GASOLINA_LITRO:'6,59',SIMULADOR_SC_GASOLINA_DATA:'semana de 06/12/2026'});
  assert.deepEqual({km:custom.ev.defaultKmPerMonth,kwh:custom.ev.kwhPer100Km,loss:custom.ev.chargingLossRate,kmL:custom.ev.combustionKmPerLiter},{km:1500,kwh:14.5,loss:0,kmL:12});
  assert.deepEqual(custom.regions.SC.fuel,{gasolinePricePerLiter:6.59,date:'semana de 06/12/2026',source:'valor configurado'});
  assert.equal(custom.regions.MG.fuel.gasolinePricePerLiter,6.37,'preço por praça não muda a outra');
  assert.equal(Simulator.loadSimulatorConfig({SIMULADOR_GASOLINA_LITRO:'6'}).regions.MG.fuel.gasolinePricePerLiter,6,'valor geral vale para as duas');
  // Preço igual ao padrão (como no producao.env.example) mantém a fonte ANP; FONTE substitui.
  assert.match(Simulator.loadSimulatorConfig({SIMULADOR_SC_GASOLINA_LITRO:'6.31',SIMULADOR_SC_GASOLINA_DATA:'29/11 a 05/12/2026'}).regions.SC.fuel.source,/^ANP/);
  assert.equal(Simulator.loadSimulatorConfig({SIMULADOR_MG_GASOLINA_LITRO:'6.49',SIMULADOR_MG_GASOLINA_FONTE:'ANP, média de MG'}).regions.MG.fuel.source,'ANP, média de MG');
  assert.throws(()=>Simulator.loadSimulatorConfig({SIMULADOR_VE_CONSUMO_KWH_100KM:'90'}),/CONSUMO_KWH_100KM/);
  assert.throws(()=>Simulator.loadSimulatorConfig({SIMULADOR_VE_KM_POR_LITRO:'0'}),/KM_POR_LITRO/);
  assert.throws(()=>Simulator.loadSimulatorConfig({SIMULADOR_MG_GASOLINA_LITRO:'0'}),/GASOLINA_LITRO/);
});

test('carro elétrico: validação de quantidade, km e consumo; km vazio usa 1.000 e "1.000" é mil',()=>{
  const config=Simulator.loadSimulatorConfig({});
  const ev=data=>Simulator.validateSimulatorInput({...validInput,electricVehicles:data},config).electricVehicles;
  assert.equal(Simulator.validateSimulatorInput(validInput,config).electricVehicles,null);
  assert.equal(ev({include:false,count:2}),null);
  const one=ev({count:1,kmPerMonth:['1.000']});
  assert.deepEqual(one.kmPerMonth,[1000]);closeTo(one.monthlyKwh,1000*16/100*1.1);assert.equal(one.kwhPer100KmInformed,false);
  const three=ev({count:3,kmPerMonth:['800','',1500],kwhPer100Km:'13,5'});
  assert.deepEqual(three.kmPerMonth,[800,1000,1500]);assert.equal(three.totalKmPerMonth,3300);
  closeTo(three.monthlyKwh,3300*13.5/100*1.1);assert.equal(three.kwhPer100KmInformed,true);
  for(const [data,message] of [[{count:0},/1 a 3/],[{count:4},/1 a 3/],[{count:1.5},/1 a 3/],[{count:1,kmPerMonth:['abc']},/km/],[{count:1,kmPerMonth:['0']},/km/],[{count:1,kmPerMonth:['20000']},/km/],[{count:1,kwhPer100Km:'5'},/kWh\/100 km/],['sim',/inválidos/]])
    assert.throws(()=>ev(data),message,JSON.stringify(data));
  assert.throws(()=>Simulator.validateSimulatorInput({...validInput,consumptionKwh:'19900',electricVehicles:{count:1}},config),/limite/);
});

test('carro elétrico: soma o consumo, compara sistema só da casa com casa + carro e calcula a gasolina evitada',()=>{
  const config=Simulator.loadSimulatorConfig({...priced,SIMULADOR_FIO_B_KWH:''});
  const home=Simulator.simulate(Simulator.validateSimulatorInput(validInput,config),config);
  const input=Simulator.validateSimulatorInput(evInput,config);
  const result=Simulator.simulate(input,config),ev=result.electricVehicles,flat=sc(config);
  assert.equal(home.electricVehicles,null);
  closeTo(result.totalConsumptionKwh,input.consumptionKwh+176,1e-9);
  // Sistema principal = casa + carro, dimensionado pelo SolarSizingEngine com o consumo total.
  const sizing=SolarSizingEngine.calculateSizing({monthlyConsumptionKwh:result.totalConsumptionKwh,connectionType:'BIPHASIC',hsp:flat.hsp,monthlyHspProfile:flat.monthlyHspProfile,performanceRatio:config.performanceRatio,modulePowerWp:config.modulePowerWp});
  assert.equal(result.moduleCount,sizing.moduleCount);assert.equal(ev.withVehicles.moduleCount,sizing.moduleCount);
  // Sistema só da casa = simulação sem o carro.
  assert.deepEqual(ev.homeOnly.priceRange,home.priceRange);assert.equal(ev.homeOnly.moduleCount,home.moduleCount);closeTo(ev.homeOnly.monthlySavings,home.monthlySavings);
  assert.ok(ev.withVehicles.moduleCount>ev.homeOnly.moduleCount);
  assert.equal(ev.extraModules,ev.withVehicles.moduleCount-ev.homeOnly.moduleCount);
  assert.deepEqual(ev.extraPriceRange,{min:result.priceRange.min-home.priceRange.min,max:result.priceRange.max-home.priceRange.max});
  // Gasolina: km ÷ km/L × preço da praça (SC 6,31).
  closeTo(ev.fuel.monthlyCost,1000/11*6.31,1e-9);assert.equal(ev.fuel.gasolinePricePerLiter,6.31);
  // Recarga na rede sem solar: aumento da conta pelos 176 kWh, na faixa de 17%.
  closeTo(ev.gridChargingMonthlyCost,176*SC_TARIFF,1e-6);
  // Com solar sobra pouco (Fio B), nunca negativo, e bem menos que a recarga na rede.
  assert.ok(ev.solarChargingMonthlyCost>=0&&ev.solarChargingMonthlyCost<ev.gridChargingMonthlyCost);
  closeTo(ev.monthlyFuelSavings,ev.fuel.monthlyCost-ev.solarChargingMonthlyCost,1e-9);
  closeTo(ev.extraPaybackYears.min,ev.extraPriceRange.min/(ev.monthlyFuelSavings*12));
  const notes=Simulator.buildLeadNotes(input,result);
  for(const part of ['Carro elétrico: 1 veículo, 1.000 km/mês','~176 kWh/mês','Sistema só da casa','Gasolina evitada','casa + carro'])assert.ok(notes.includes(part),part);
  // Sem custo do kit, não há acréscimo de preço nem retorno, mas a gasolina aparece.
  const unpriced=Simulator.loadSimulatorConfig({});
  const free=Simulator.simulate(Simulator.validateSimulatorInput(evInput,unpriced),unpriced).electricVehicles;
  assert.equal(free.extraPriceRange,null);assert.equal(free.extraPaybackYears,null);assert.ok(free.monthlyFuelSavings>0);
});

test('rota pública grava no lead o carro elétrico e os km, e o painel filtra esses leads',async t=>{
  const dir=path.join(__dirname,'tmp','simulator-ev-'+crypto.randomUUID());fs.mkdirSync(dir,{recursive:true});
  const server=createServer({dataDir:dir,simulatorConfig:Simulator.loadSimulatorConfig(priced)});await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(async()=>{await new Promise(r=>server.close(r));fs.rmSync(dir,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+server.address().port;
  async function request(route,method='GET',data,cookie=''){
    const response=await fetch(base+route,{method,headers:{'Content-Type':'application/json',cookie},body:data?JSON.stringify(data):undefined});
    return {status:response.status,data:await response.json(),cookie:response.headers.get('set-cookie')?.split(';')[0]};
  }
  const config=await request('/api/public/simulador/config');
  assert.equal(config.data.electricVehicle.kwhPer100Km,16);assert.equal(config.data.electricVehicle.maxVehicles,3);
  assert.equal(config.data.regions[0].fuel.gasolinePricePerLiter,6.31);
  const page=await fetch(base+'/simular').then(r=>r.text());
  assert.match(page,/Quero incluir carro elétrico \(atual ou futuro\)/);
  const withEv=await request('/api/public/simulador','POST',{...validInput,electricVehicles:{count:2,kmPerMonth:['1000','600']}});
  assert.equal(withEv.status,201);
  assert.equal(withEv.data.simulation.electricVehicles.totalKmPerMonth,1600);
  assert.match(withEv.data.whatsappMessage,/Carro elétrico: 2 veículos/);
  const without=await request('/api/public/simulador','POST',validInput);
  assert.equal(without.status,201);
  const admin=(await request('/api/auth/setup','POST',{name:'Admin',email:'admin@example.com',password:'admin-password-123'})).cookie;
  const all=await request('/api/admin/leads','GET',null,admin);
  const evLead=all.data.items.find(item=>item.protocol===withEv.data.protocol),plain=all.data.items.find(item=>item.protocol===without.data.protocol);
  assert.deepEqual(evLead.electricVehicles,{count:2,kmPerMonth:1600});
  assert.match(evLead.service,/carro elétrico/);assert.match(evLead.notes,/Carro elétrico/);
  assert.equal(plain.electricVehicles,null);
  const filtered=await request('/api/admin/leads?ev=1','GET',null,admin);
  assert.deepEqual(filtered.data.items.map(item=>item.protocol),[withEv.data.protocol]);
});
