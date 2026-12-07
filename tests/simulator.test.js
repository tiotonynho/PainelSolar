const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const Simulator=require('../simulator-service');
const SolarSizingEngine=require('../solar-sizing-engine');
const PricingEngine=require('../pricing-engine');
const {SIMULATOR_DEFAULTS}=require('../pricing-config');
const {createServer}=require('../server');

// SIMULADOR_FIO_B_KWH=0 isola o cálculo de preço; o Fio B tem testes próprios.
const priced={SIMULADOR_KIT_CUSTO_WP_MIN:'2,00',SIMULADOR_KIT_CUSTO_WP_MAX:'2,50',SIMULADOR_FIO_B_KWH:'0'};
const validInput={name:'Ana Silva',phone:'(48) 99999-1111',city:'Palhoça',roofType:'TILE',billAmount:'460',privacyAccepted:true};
const closeTo=(actual,expected,tolerance=1e-9)=>assert.ok(Math.abs(actual-expected)<=tolerance,`expected ${expected}, got ${actual}`);

test('configuração do simulador usa os padrões documentados e aceita variáveis de ambiente',()=>{
  const defaults=Simulator.loadSimulatorConfig({});
  assert.equal(defaults.tariffPerKwh,SIMULATOR_DEFAULTS.tariffPerKwh);
  assert.equal(defaults.kitCostPerWpMin,null);
  assert.equal(defaults.whatsappNumber,'');
  closeTo(defaults.hsp,SolarSizingEngine.DEFAULT_MONTHLY_HSP.reduce((a,b)=>a+b,0)/12,1e-9);
  const custom=Simulator.loadSimulatorConfig({...priced,SIMULADOR_TARIFA_KWH:'0,98',SIMULADOR_WHATSAPP:'(48) 99999-0000'});
  assert.equal(custom.tariffPerKwh,0.98);
  assert.equal(custom.kitCostPerWpMin,2);assert.equal(custom.kitCostPerWpMax,2.5);
  assert.equal(custom.whatsappNumber,'5548999990000');
  assert.throws(()=>Simulator.loadSimulatorConfig({SIMULADOR_KIT_CUSTO_WP_MIN:'2'}),/juntos/);
  assert.throws(()=>Simulator.loadSimulatorConfig({SIMULADOR_KIT_CUSTO_WP_MIN:'3',SIMULADOR_KIT_CUSTO_WP_MAX:'2'}),/máximo/);
  assert.throws(()=>Simulator.loadSimulatorConfig({SIMULADOR_TARIFA_KWH:'abc'}),/inválida/);
});

test('simulação converte a conta em kWh pela tarifa e usa o SolarSizingEngine e o PricingEngine',()=>{
  const config=Simulator.loadSimulatorConfig(priced);
  const input=Simulator.validateSimulatorInput(validInput,config);
  assert.equal(input.inputMode,'bill');
  closeTo(input.consumptionKwh,460/1.15);
  assert.equal(input.phone,'48999991111');
  const result=Simulator.simulate(input,config);
  const sizing=SolarSizingEngine.calculateSizing({monthlyConsumptionKwh:400,connectionType:'BIPHASIC',hsp:config.hsp,performanceRatio:config.performanceRatio,modulePowerWp:config.modulePowerWp});
  assert.equal(result.moduleCount,sizing.moduleCount);
  closeTo(result.installedKwp,sizing.installedDcPowerWp/1000);
  closeTo(result.monthlyGenerationKwh,sizing.estimatedMonthlyGenerationKwh);
  const compensated=Math.min(sizing.estimatedMonthlyGenerationKwh,sizing.compensableConsumptionKwh);
  closeTo(result.monthlySavings,compensated*1.15,1e-6);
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
    [{...validInput,city:'Outra',otherCity:''},/cidade/],
    [{...validInput,roofType:'PALHA'},/telhado/],
    [{...validInput,billAmount:''},/conta/],
    [{...validInput,billAmount:'abc'},/números/],
    [{...validInput,billAmount:'50'},/pelo menos/],
    [{...validInput,billAmount:'',consumptionKwh:'999999'},/limite/],
    [{...validInput,website:'http://spam'},/Não foi possível/]
  ];
  for(const [data,message] of invalid)assert.throws(()=>Simulator.validateSimulatorInput(data,config),message);
  const other=Simulator.validateSimulatorInput({...validInput,city:'Outra',otherCity:'São José'},config);
  assert.equal(other.city,'São José');assert.equal(other.outsideServiceArea,true);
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
  assert.deepEqual(config.data.cities,['Florianópolis','Biguaçu','Palhoça']);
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
  assert.equal(lead.phone,'48999991111');assert.equal(lead.email,'');assert.equal(lead.city,'Palhoça');assert.equal(lead.state,'SC');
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
  assert.equal(base.taxOnPriceRate,0);assert.equal(taxed.taxOnPriceRate,0.08);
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
  assert.equal(config.simultaneityRate,0.3);assert.equal(config.fioBPerKwh,0.2);assert.equal(config.fioBSource,'configured');
  const savings=Simulator.calculateSavings({monthlyGenerationKwh:400,compensableConsumptionKwh:380},config);
  assert.equal(savings.compensatedKwh,380);
  assert.equal(savings.selfConsumedKwh,120);
  closeTo(savings.injectedCompensatedKwh,260);
  closeTo(savings.fioBMonthlyCost,260*0.2);
  closeTo(savings.monthlySavings,380*1.15-260*0.2,1e-9);
  const noFioB=Simulator.calculateSavings({monthlyGenerationKwh:400,compensableConsumptionKwh:380},Simulator.loadSimulatorConfig({SIMULADOR_FIO_B_KWH:'0'}));
  assert.equal(noFioB.fioBApplied,false);closeTo(noFioB.monthlySavings,380*1.15);
  const custom=Simulator.loadSimulatorConfig({SIMULADOR_FIO_B_KWH:'0.2',SIMULADOR_SIMULTANEIDADE_PCT:'50'});
  closeTo(Simulator.calculateSavings({monthlyGenerationKwh:400,compensableConsumptionKwh:380},custom).fioBMonthlyCost,(380-200)*0.2);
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
  const config=Simulator.loadSimulatorConfig({});
  assert.equal(config.tusdB1PerMwh,414.04);assert.equal(config.tusdCompensatedRate,0.7595);assert.equal(config.tariffWithoutTaxesPerKwh,0.75975);
  assert.equal(config.fioBSource,'calculated');
  const withoutTaxes=414.04*(1-0.7595)/1000;
  closeTo(withoutTaxes,0.0996,0.0001);
  closeTo(config.fioBPerKwh,withoutTaxes*1.15/0.75975,1e-12);
  closeTo(config.fioBPerKwh,0.1507,0.0001);
  assert.equal(config.fioBChargeRate,undefined,'sem percentual separado: a Tabela 4 já inclui a transição');
  const y2026=Simulator.loadSimulatorConfig({SIMULADOR_TUSD_COMPENSADA_PCT:'80,76'});
  closeTo(y2026.fioBPerKwh,414.04*(1-0.8076)/1000*1.15/0.75975,1e-12);
  const otherTariff=Simulator.loadSimulatorConfig({SIMULADOR_TARIFA_KWH:'1.00'});
  closeTo(otherTariff.fioBPerKwh,withoutTaxes*1/0.75975,1e-12);
  assert.equal(Simulator.loadSimulatorConfig({SIMULADOR_FIO_B_KWH:'0,15'}).fioBPerKwh,0.15);
  assert.throws(()=>Simulator.loadSimulatorConfig({SIMULADOR_TARIFA_SEM_TRIBUTOS_KWH:'0'}),/SEM_TRIBUTOS/);
  const input=Simulator.validateSimulatorInput(validInput,config);
  const result=Simulator.simulate(input,config);
  assert.equal(result.fioB.applied,true);
  closeTo(result.fioB.monthlyCost,result.fioB.injectedCompensatedKwh*config.fioBPerKwh);
});
