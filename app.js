const months=['JAN','FEV','MAR','ABR','MAI','JUN','JUL','AGO','SET','OUT','NOV','DEZ'];
let activeMonthlyHsp=[...SolarSizingEngine.DEFAULT_MONTHLY_HSP];
let hspSourceLabel='Valor padrão/manual';
let hspLookupId=0;
const form=document.querySelector('#quoteForm');
const grid=document.querySelector('#consumptionGrid');
const quoteTypePanel=document.querySelector('#quoteTypePanel');
const quoteStepper=document.querySelector('#quoteStepper');
let currentStep=1;
let lastResult=null;
const defaultModuleArea=2.645;
const additionalServiceDefinitions=[
  {field:'serviceDismount',label:'Desmontagem de módulos'},
  {field:'serviceAssembly',label:'Montagem de sistema'},
  {field:'serviceExpansion',label:'Ampliação de sistema'},
  {field:'serviceInverterReplacement',label:'Troca de inversor'},
  {field:'serviceMaintenance',label:'Manutenção geral'}
];

months.forEach((month,index)=>{grid.insertAdjacentHTML('beforeend',`<label>${month}<input class="consumption" type="number" min="0" step="1" value="400" aria-label="Consumo ${month}"></label>`)});

const money=value=>new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'}).format(value);
const number=(value,digits=2)=>new Intl.NumberFormat('pt-BR',{minimumFractionDigits:digits,maximumFractionDigits:digits}).format(value);
const field=name=>form.elements[name];
const values=()=>Object.fromEntries(new FormData(form));
const solarApi=window.SolarApi?.createClient?.({timeoutMs:20000});
let activeCommercialConfig=null;

function resetCityOptions(message='Escolha a UF primeiro'){
  const city=field('city');
  city.replaceChildren(new Option(message,''));
  city.value='';
  city.disabled=true;
}

function fillCities(uf,selected=''){
  const city=field('city');
  const cities=window.SOLAR_LOCALITIES?.municipalities?.[uf]||[];
  city.replaceChildren(new Option(cities.length?'Cidade':'Cidade indisponível',''));
  for(const item of cities)city.add(new Option(item.name,item.name));
  city.disabled=!cities.length;
  if(selected&&cities.some(item=>item.name===selected))city.value=selected;
}

function setHspStatus(message){
  const status=document.querySelector('#hspStatus');
  if(status)status.textContent=message;
}

async function updateSolarHsp(){
  if(!solarApi||!field('state').value||!field('city').value)return;
  const requestId=++hspLookupId;
  const params=new URLSearchParams({state:field('state').value,city:field('city').value});
  setHspStatus('Consultando HSP da região...');
  try{
    const data=await solarApi('solar/hsp?'+params.toString());
    if(requestId!==hspLookupId)return;
    const monthlyOrder=['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'];
    activeMonthlyHsp=monthlyOrder.map(month=>Number(data.monthly?.[month])||Number(data.hsp));
    hspSourceLabel=`${data.source}; ${data.range}`;
    field('hsp').value=Number(data.hsp).toFixed(4);
    setHspStatus(`HSP automático: ${number(Number(data.hsp),2)} h/dia em ${data.matchedCity}/${data.state}.`);
    updateDimensioningPreview();
  }catch(error){
    if(requestId!==hspLookupId)return;
    setHspStatus(error.code==='AUTH_REQUIRED'?'Entre para buscar o HSP automático.':'Não foi possível buscar o HSP. Ajuste manualmente.');
  }
}

function setupLocalities(){
  const state=field('state');
  const localities=window.SOLAR_LOCALITIES;
  if(!localities?.states?.length){resetCityOptions('Cidade');return;}
  const selectedState=state.value;
  const selectedCity=field('city').value;
  state.replaceChildren(new Option('UF',''));
  for(const item of localities.states)state.add(new Option(`${item.uf} - ${item.name}`,item.uf));
  state.value=selectedState;
  if(state.value)fillCities(state.value,selectedCity);
  else resetCityOptions();
  state.addEventListener('change',()=>{fillCities(state.value);setHspStatus('Escolha a cidade para atualizar o HSP.');});
  field('city').addEventListener('change',updateSolarHsp);
}

const defaultTitle=document.title;
function showView(id){
  if(id!=='proposal')document.title=defaultTitle;
  document.body.dataset.print=id==='contract'?'contract':'proposal';
  document.querySelectorAll('.view').forEach(v=>v.classList.remove('active-view'));
  document.querySelector(`#${id}`).classList.add('active-view');
  document.querySelectorAll('.nav-item').forEach(b=>b.classList.toggle('active',b.dataset.view===id));
  const titles={dashboard:'Visão geral',quote:'Novo orçamento',diagnostics:'Diagnósticos energéticos',leads:'Leads',clients:'Clientes',settings:'Configurações',proposal:'Proposta gerada',contracts:'Contratos',contract:'Contrato'};
  document.querySelector('#pageTitle').textContent=({team:'Equipe',account:'Minha conta'})[id]||titles[id]||'Pórtico Solar Energy';
  window.scrollTo({top:0,behavior:'smooth'});
}

function updateAverage(){
  const list=consumptionValues();
  const avg=SolarSizingEngine.calculateAverageConsumption(list);
  const available=Number(field('connection').value)||0;
  document.querySelector('#averageConsumption').textContent=`${number(avg,0)} kWh`;
  document.querySelector('#compensableConsumption').textContent=`${number(Math.max(avg-available,0),0)} kWh`;
}

function consumptionValues(){
  return [...document.querySelectorAll('.consumption')].map(i=>Number(i.value)||0);
}

function dimensioningEstimate(data=values(),consumption=consumptionValues()){
  const input={monthlyConsumptions:consumption,hsp:Number(data.hsp),performanceRatio:Number(data.performance),modulePowerWp:Number(data.modulePower),connectionType:data.connection,monthlyHspProfile:activeMonthlyHsp};
  const sizing=SolarSizingEngine.validateSizingInput(input).valid?SolarSizingEngine.calculateSizing(input):SolarSizingEngine.emptySizingResult(input);
  return {
    ...sizing,
    consumption:sizing.monthlyConsumptions,
    average:sizing.averageConsumptionKwh,
    targetMonthly:sizing.compensableConsumptionKwh,
    performance:sizing.performanceRatio,
    modulePower:sizing.modulePowerWp,
    requiredKwp:sizing.requiredDcPowerWp/1000,
    modules:sizing.moduleCount,
    installedKwp:sizing.installedDcPowerWp/1000,
    generation:sizing.monthlyGenerationKwh,
    annualGeneration:sizing.estimatedAnnualGenerationKwh
  };
}

function updateDimensioningPreview(){
  const estimate=dimensioningEstimate();
  const fields={
    moduleCountPreview:String(estimate.modules),
    installedPowerPreview:`${number(estimate.installedKwp)} kWp`,
    monthlyGenerationPreview:`${number(estimate.annualGeneration/12,0)} kWh`,
    annualGenerationPreview:`${number(estimate.annualGeneration,0)} kWh`
  };
  for(const [id,text] of Object.entries(fields)){
    const item=document.querySelector(`#${id}`);
    if(item)item.textContent=text;
  }
}

function percentageRate(data,name){
  return Number(data[name]||0)/100;
}

function selectedAdditionalServices(data=values()){
  return additionalServiceDefinitions
    .filter(service=>data[service.field]==='1')
    .map(service=>{
      const quantity=Math.max(Number(data[service.field+'Quantity'])||0,0);
      const unitValue=Math.max(Number(data[service.field+'Unit'])||0,0);
      return {...service,quantity,unitValue,total:quantity*unitValue};
    })
    .filter(service=>service.quantity>0||service.unitValue>0);
}

function additionalServicesTotal(data=values()){
  return selectedAdditionalServices(data).reduce((sum,service)=>sum+service.total,0);
}

function isServicesQuote(data=values()){
  return data.quoteType==='services';
}

function legacyPricingFor(data){
  if(!window.PricingEngine)return null;
  const servicesQuote=isServicesQuote(data);
  return window.PricingEngine.calculatePricing({
    mode:'LEGACY',
    servicesQuote,
    hybrid:!servicesQuote&&data.systemType==='hybrid',
    kitCost:Number(data.kitCost)||0,
    batteryCost:Number(data.batteryCost)||0,
    additionalServices:selectedAdditionalServices(data),
    legacyRates:{
      marginRate:percentageRate(data,'margin'),
      installationRateDecimal:percentageRate(data,'installationRate'),
      engineeringRateDecimal:percentageRate(data,'engineeringRate'),
      taxRateDecimal:percentageRate(data,'taxRate')
    }
  });
}

function standardPricingFor(data){
  if(!window.PricingEngine)return null;
  const config=activeCommercialConfig;
  return window.PricingEngine.calculatePricing({
    mode:'STANDARD',
    equipmentCost:Number(data.equipmentCost||0),
    installationCostCents:config?.defaultInstallationCostCents,
    engineeringCostCents:config?.defaultEngineeringCostCents,
    storageCost:!isServicesQuote(data)&&data.systemType==='hybrid'?(Number(data.batteryCost)||0):0,
    additionalServices:selectedAdditionalServices(data),
    markupRate:config?.defaultMarkupRate,
    targetMarginRate:config?.defaultTargetMarginRate,
    commissionRate:config?.defaultCommissionRate,
    commissionBase:config?.defaultCommissionBase,
    taxRate:config?.defaultTaxRate,
    taxBase:config?.defaultTaxBase,
    freightRequired:config?.defaultFreightRequired===true
  });
}

function pricingFor(data){
  return data.pricingMode==='STANDARD'?standardPricingFor(data):legacyPricingFor(data);
}

function pricingAmount(cents){
  return typeof cents==='number'?cents/100:0;
}

function investmentBreakdown(){
  const data=values();
  const servicesQuote=isServicesQuote(data);
  const pricing=pricingFor(data);
  if(pricing)return {
    kitCost:pricingAmount(pricing.costs.equipment),
    storageCost:pricingAmount(pricing.costs.storage),
    serviceCost:pricingAmount(pricing.costs.additionalServices),
    marginCost:pricingAmount(pricing.commercial.markupAmount),
    installationCost:pricingAmount(pricing.costs.installation),
    engineeringCost:pricingAmount(pricing.costs.engineering),
    taxCost:pricingAmount(pricing.commercial.taxAmount),
    total:pricingAmount(pricing.price.customerPrice)
  };
  const kitCost=servicesQuote?0:Number(data.kitCost)||0;
  const storageCost=!servicesQuote&&data.systemType==='hybrid'?(Number(data.batteryCost)||0):0;
  const serviceCost=additionalServicesTotal(data);
  const marginCost=kitCost*percentageRate(data,'margin');
  const installationCost=kitCost*percentageRate(data,'installationRate');
  const engineeringCost=kitCost*percentageRate(data,'engineeringRate');
  const taxCost=kitCost*percentageRate(data,'taxRate');
  const total=kitCost+marginCost+installationCost+engineeringCost+taxCost+storageCost+serviceCost;
  return {kitCost,storageCost,serviceCost,marginCost,installationCost,engineeringCost,taxCost,total};
}

function updateInvestmentPreview(){
  const breakdown=investmentBreakdown();
  const amounts={marginAmount:breakdown.marginCost,installationAmount:breakdown.installationCost,engineeringAmount:breakdown.engineeringCost,taxAmount:breakdown.taxCost,additionalServicesAmount:breakdown.serviceCost};
  for(const [id,value] of Object.entries(amounts)){
    const item=document.querySelector(`#${id}`);
    if(item)item.textContent=money(value);
  }
  const preview=document.querySelector('#totalInvestmentPreview');
  if(preview)preview.textContent=money(breakdown.total);
  const data=values();
  const costField=data.pricingMode==='STANDARD'?'equipmentCost':'kitCost';
  const missingCost=!isServicesQuote(data)&&String(field(costField)?.value??'').trim()==='';
  document.querySelectorAll('[data-final-price]').forEach(output=>{
    output.textContent=missingCost?'Informe o custo':money(breakdown.total);
    output.closest('.final-price-field')?.classList.toggle('is-empty',missingCost);
  });
}

function setStep(step){
  if(isServicesQuote()&&step===2)step=3;
  currentStep=step;
  document.querySelectorAll('.step-panel').forEach(p=>p.classList.toggle('active',Number(p.dataset.step)===step));
  document.querySelectorAll('.step').forEach((s,i)=>s.classList.toggle('active',i<step));
  document.querySelector('#prevStep').classList.toggle('hidden',step===1);
  document.querySelector('#nextStep').textContent=step===3?'Gerar proposta →':'Continuar →';
}

function showQuoteChooser(){
  showView('quote');
  quoteTypePanel.hidden=false;
  quoteStepper.hidden=true;
  form.hidden=true;
}

function showQuoteForm(){
  quoteTypePanel.hidden=true;
  quoteStepper.hidden=isServicesQuote();
  form.hidden=false;
}

function startQuote(type){
  window.dispatchEvent(new Event('newquotestarted'));
  field('quoteType').value=type;
  syncQuoteType();
  showQuoteForm();
  setStep(1);
  showView('quote');
}

function restoreQuoteForm(proposal){
  ++hspLookupId;
  form.reset();
  for(const control of form.elements){
    if(!control.name||!Object.prototype.hasOwnProperty.call(proposal,control.name)||['state','city'].includes(control.name))continue;
    if(control.type==='checkbox')control.checked=proposal[control.name]===true||proposal[control.name]==='1';
    else if(['string','number'].includes(typeof proposal[control.name]))control.value=proposal[control.name];
  }
  field('quoteType').value=proposal.quoteType==='services'||proposal.servicesQuote?'services':'system';
  field('systemType').value=proposal.hybrid?'hybrid':(proposal.systemType||'grid');
  field('state').value=proposal.state||'';fillCities(proposal.state,proposal.city);
  if(proposal.city&&!field('city').value){field('city').add(new Option(proposal.city,proposal.city));field('city').disabled=false;field('city').value=proposal.city;}
  for(const service of additionalServiceDefinitions){
    const saved=(proposal.additionalServices||[]).find(item=>item.field===service.field||item.label===service.label);
    field(service.field).checked=!!saved;
    if(saved){field(service.field+'Quantity').value=saved.quantity;field(service.field+'Unit').value=saved.unitValue;}
  }
  document.querySelectorAll('.consumption').forEach((input,index)=>input.value=proposal.consumption?.[index]??'');
  activeMonthlyHsp=Array.isArray(proposal.solarProfile)&&proposal.solarProfile.length===12?[...proposal.solarProfile]:[...SolarSizingEngine.DEFAULT_MONTHLY_HSP];
  hspSourceLabel=proposal.hspSource||'Valor salvo no orçamento';
  if(proposal.kitCost===undefined)field('kitCost').value=proposal.pricingSnapshot?.equipmentCostCents!==null&&proposal.pricingSnapshot?.equipmentCostCents!==undefined?proposal.pricingSnapshot.equipmentCostCents/100:'';
  document.querySelectorAll('select[data-fills]').forEach(syncBrandPicker);
  syncQuoteType();showQuoteForm();setStep(1);updateAverage();
  setHspStatus('Dados recuperados do orçamento salvo.');showView('quote');
}

function calculate(){
  const d=values();
  const servicesQuote=isServicesQuote(d);
  const dimensioning=dimensioningEstimate(d);
  const {consumption,average,targetMonthly,modules,installedKwp,generation,annualGeneration}=dimensioning;
  const tariff=servicesQuote?0:Number(d.tariff);
  const annualSavings=Math.min(annualGeneration,targetMonthly*12)*tariff;
  const kitCost=servicesQuote?0:Number(d.pricingMode==='STANDARD'?d.equipmentCost:d.kitCost);
  const hybrid=!servicesQuote&&d.systemType==='hybrid';
  const storageCost=hybrid?Number(d.batteryCost):0;
  const storageCapacity=hybrid?Number(d.batteryCapacity)*Number(d.batteryQuantity):0;
  const usableCapacity=storageCapacity*Number(d.batteryDod||0)/100;
  const autonomy=hybrid?usableCapacity/Number(d.backupLoad):0;
  const marginCost=kitCost*percentageRate(d,'margin');
  const installationCost=kitCost*percentageRate(d,'installationRate');
  const engineeringCost=kitCost*percentageRate(d,'engineeringRate');
  const taxCost=kitCost*percentageRate(d,'taxRate');
  const additionalServices=selectedAdditionalServices(d);
  const serviceCost=additionalServices.reduce((sum,service)=>sum+service.total,0);
  const pricing=pricingFor(d);
  const investment=pricing?pricingAmount(pricing.price.customerPrice):kitCost+marginCost+installationCost+engineeringCost+taxCost+storageCost+serviceCost;
  const payback=investment/annualSavings;
  return {...d,quoteType:servicesQuote?'services':'system',servicesQuote,hybrid,hspSource:hspSourceLabel,solarProfile:[...activeMonthlyHsp],storageCost,serviceCost,additionalServices,storageCapacity,usableCapacity,autonomy,consumption,average,targetMonthly,modules:servicesQuote?0:modules,installedKwp:servicesQuote?0:installedKwp,generation:servicesQuote?generation.map(()=>0):generation,annualGeneration:servicesQuote?0:annualGeneration,annualSavings,investment,payback,area:servicesQuote?0:modules*defaultModuleArea};
}

function buildProposal(r,{notify=true,issuedAt}={}){
  const date=new Intl.DateTimeFormat('pt-BR',{dateStyle:'long'}).format(issuedAt?new Date(issuedAt):new Date());
  const connection=[...field('connection').options].find(option=>option.value===String(r.connection))?.textContent||'Não informada';
  const servicesQuote=r.quoteType==='services'||r.servicesQuote;
  document.querySelector('#pDate').textContent=date;
  document.querySelector('#pClientCover').textContent=r.clientName;
  document.title=r.clientName||defaultTitle; // nome do PDF ao guardar (Chrome/Safari usam o título)
  document.querySelector('.cover-copy h2').innerHTML=servicesQuote?'Servi\u00e7os solares.<br>Execu\u00e7\u00e3o com clareza.':'Energia limpa.<br>Economia de verdade.';
  document.querySelector('#pPowerCover').previousElementSibling.textContent=servicesQuote?'Tipo de proposta':'Pot\u00eancia do sistema';
  document.querySelector('#pPowerCover').textContent=servicesQuote?'Servi\u00e7os':`${number(r.installedKwp)} kWp`;
  document.querySelector('#pSavingsCover').previousElementSibling.textContent=servicesQuote?'Valor dos servi\u00e7os':'Economia no 1\u00ba ano';
  document.querySelector('#pSavingsCover').textContent=servicesQuote?money(r.investment):money(r.annualSavings);
  document.querySelector('#pClient').textContent=r.clientName;
  document.querySelector('#pAddress').textContent=`${r.address}, ${r.city}/${r.state}`;
  const footer=PricingConfig.proposalFooter(r.state);document.querySelector('#pFooterCompany').textContent=footer.company;document.querySelector('#pFooterContact').textContent=footer.contact;
  document.querySelector('#pInstallation').textContent=r.installation||'Não informada';
  document.querySelector('#pConnection').textContent=`Ligação ${connection.toLowerCase()}`;
  document.querySelector('#pPower').textContent=`${number(r.installedKwp)} kWp`;
  document.querySelector('#pModules').textContent=`${r.modules} × ${r.modulePower} W`;
  document.querySelector('#pGeneration').textContent=`${number(r.annualGeneration,0)} kWh`;
  document.querySelector('#pArea').textContent=`${number(r.area??Number(r.modules)*defaultModuleArea)} m²`;
  document.querySelector('#pMonthlyAverage').textContent=`${number(r.annualGeneration/12,0)} kWh/mês`;
  document.querySelector('#pInvestment').textContent=money(r.investment);
  document.querySelector('#pPayback').textContent=Number.isFinite(r.payback)?`${number(r.payback)} anos`:'Não aplicável';
  document.querySelector('#pAnnualSavings').textContent=money(r.annualSavings);
  document.querySelector('#pMonthlySavings').textContent=money(r.annualSavings/12);
  document.querySelector('.result-grid').hidden=servicesQuote;
  document.querySelector('.chart-card').hidden=servicesQuote;
  document.querySelector('.equipment-page').hidden=servicesQuote;
  document.querySelector('.economy-row').hidden=servicesQuote;
  document.querySelector('.finance-page .equipment').hidden=servicesQuote;
  document.querySelector('.finance-highlight div:first-child span').textContent=servicesQuote?'Servi\u00e7os or\u00e7ados':'Equipamentos, projeto e instala\u00e7\u00e3o';
  const generation=Array.isArray(r.generation)?r.generation:[];
  document.querySelector('.chart-card').hidden=servicesQuote||generation.length!==12;
  const max=Math.max(...generation,1);
  document.querySelector('#generationChart').innerHTML=servicesQuote?'':generation.map((v,i)=>`<div class="bar-wrap" title="${months[i]}: ${number(v,0)} kWh"><div class="bar" style="height:${v/max*92}%"></div><span class="bar-label">${months[i]}</span></div>`).join('');
  renderEquipment(r);
  if(notify)window.dispatchEvent(new CustomEvent('proposalbuilt',{detail:r}));
}

function renderEquipment(r){
  const type=r.hybrid?'Sistema híbrido com baterias':'Sistema conectado à rede';
  document.querySelector('#pSystemDescription').textContent=type+(r.hybrid?' • Armazenamento e alimentação de cargas essenciais, conforme projeto de backup.':' • Geração solar para compensação do consumo de energia.');
  let badge=document.querySelector('#pSystemBadge');
  if(!badge){badge=document.createElement('div');badge.id='pSystemBadge';badge.className='system-badge';document.querySelector('.cover-copy').prepend(badge);}
  badge.textContent=type;
  const moduleLabel=[r.moduleBrand,r.moduleModel].filter(Boolean).join(' ')||'Marca e modelo a definir';
  const inverterLabel=[r.inverterBrand,r.inverterModel].filter(Boolean).join(' ')||'Marca e modelo a definir';
  const cards=[
    ['MÓDULOS FOTOVOLTAICOS',moduleLabel,`${r.modules} unidades · ${r.modulePower} W por módulo · ${number(r.installedKwp)} kWp`],
    [r.hybrid?'INVERSOR HÍBRIDO':r.inverterType==='micro'?'MICROINVERSOR':'INVERSOR STRING',inverterLabel,`${r.inverterQuantity} unidades · ${number(Number(r.inverterPower))} kW por inversor`]
  ];
  if(r.hybrid)cards.push(['BATERIAS',`${r.batteryBrand} ${r.batteryModel}`,`${r.batteryQuantity} unidades · ${number(r.storageCapacity)} kWh nominais`]);
  const container=document.querySelector('#pEquipmentCards');
  container.replaceChildren(...cards.map(([label,title,detail])=>{
    const card=document.createElement('article');card.className='equipment-card';
    for(const [tag,text] of [['small',label],['h3',title],['p',detail]]){const el=document.createElement(tag);el.textContent=text;card.append(el);}
    return card;
  }));
  const storage=document.querySelector('#pStorage');storage.hidden=!r.hybrid;
  storage.textContent=r.hybrid?`Energia utilizável: ${number(r.usableCapacity)} kWh • Autonomia teórica: ${number(r.autonomy)} h com carga média de ${number(Number(r.backupLoad))} kW. Descarga considerada: ${r.batteryDod}%. Perdas, reserva e picos de carga podem reduzir a autonomia. Backup depende de circuito dedicado e validação técnica.`:'';
  document.querySelector('#pAssumptions').textContent=`O sistema proposto foi personalizado para atender a unidade onde o HSP: ${number(Number(r.hsp))} h/dia · Fonte HSP: ${r.hspSource}. Performance ratio: ${number(Number(r.performance)*100,0)}% · Orientação: ${r.orientation}. Área estimada por referência técnica de ${number(defaultModuleArea,3)} m² por módulo, sem corredores. Economia limitada ao consumo compensável informado, com tarifa de ${money(Number(r.tariff))}/kWh; não inclui reajustes, degradação ou custos de manutenção. O armazenamento não acrescenta geração nem economia à estimativa. Custo adicional de armazenamento e backup: ${money(r.storageCost)}.`;
  const items=[`${r.modules} módulos ${moduleLabel}`,`${r.inverterQuantity} × ${inverterLabel}`,'Projeto de engenharia e homologação','Estrutura de fixação e instalação','Proteções elétricas e conectores','Aplicativo de monitoramento em tempo real'];
  if(r.hybrid)items.push(`${r.batteryQuantity} baterias ${r.batteryBrand} ${r.batteryModel} e instalação de backup`);
  const services=r.additionalServices||[];
  const serviceBlock=document.querySelector('#pAdditionalServicesBlock');
  const serviceList=document.querySelector('#pAdditionalServices');
  const serviceNotes=document.querySelector('#pAdditionalServicesNotes');
  serviceBlock.hidden=!services.length;
  if(services.length){
    serviceList.replaceChildren(...services.map(service=>{
      const li=document.createElement('li');
      li.textContent=`${service.label}: ${number(service.quantity,0)} × ${money(service.unitValue)} = ${money(service.total)}`;
      return li;
    }));
    serviceNotes.hidden=!r.serviceNotes;
    serviceNotes.textContent=r.serviceNotes?`Observações: ${r.serviceNotes}`:'';
    services.forEach(service=>items.push(service.label));
  }else{
    serviceList.replaceChildren();
    serviceNotes.textContent='';
  }
  document.querySelector('#pEquipment').replaceChildren(...items.map(text=>{const li=document.createElement('li');li.textContent=text;return li;}));
}

function syncSystem(){
  const services=isServicesQuote();
  const hybrid=field('systemType').value==='hybrid';
  const section=document.querySelector('#hybridFields');section.hidden=services||!hybrid;section.disabled=services||!hybrid;
  [...field('inverterType').options].forEach(option=>option.disabled=hybrid?option.value!=='hybrid':option.value==='hybrid');
  if(hybrid)field('inverterType').value='hybrid';
  else if(field('inverterType').value==='hybrid')field('inverterType').value='string';
}

function toggleControl(name,hidden){
  const control=field(name);
  if(!control)return;
  control.disabled=hidden;
  const wrapper=control.closest('.rate-line')||control.closest('label');
  if(wrapper)wrapper.hidden=hidden;
}

function syncQuoteType(){
  const services=isServicesQuote();
  const kitControls=['systemType','moduleBrand','moduleModel','inverterBrand','inverterModel','inverterType','inverterPower','inverterQuantity','modulePower','batteryBrand','batteryModel','batteryCapacity','batteryQuantity','batteryDod','backupLoad','batteryCost','tariff','hsp','performance','kitCost','margin','installationRate','engineeringRate','taxRate','energyInflation','orientation'];
  kitControls.forEach(name=>toggleControl(name,services));
  document.querySelector('.quote-type-field').hidden=true;
  document.querySelector('.dimensioning-preview').hidden=services;
  quoteStepper.hidden=services||form.hidden;
  const sections=document.querySelectorAll('.step-panel[data-step="3"] .field-section');
  if(sections[0]){
    sections[0].querySelector('h3').textContent=services?'01 / Tipo de or\u00e7amento':'01 / Equipamentos do projeto';
    sections[0].querySelector('p').textContent=services?'Selecione os servi\u00e7os avulsos e informe os valores de execu\u00e7\u00e3o.':'Informe marca e modelo conforme o or\u00e7amento do fornecedor.';
  }
  if(sections[1])sections[1].hidden=services;
  const title=document.querySelector('.step-panel[data-step="3"] .form-title');
  if(title){
    title.querySelector('h2').textContent=services?'Orçamento de serviços':'Parâmetros do sistema';
    title.querySelector('p').textContent=services?'Selecione os serviços e informe quantidade, valor e observações.':'Ajuste tarifa, módulo, desempenho e condições comerciais.';
  }
  const totalHelp=document.querySelector('#totalInvestmentPreview')?.nextElementSibling;
  if(totalHelp)totalHelp.textContent=services?'Total dos servi\u00e7os selecionados.':'Kit + percentuais sobre o kit + armazenamento, quando houver.';
  syncSystem();
  syncPricingMode();
  updateInvestmentPreview();
  updateDimensioningPreview();
}

function syncPricingMode(){
  const standard=field('pricingMode')?.value==='STANDARD';
  const equipment=field('equipmentCost'),equipmentWrapper=document.querySelector('#standardEquipmentCostField');
  if(equipmentWrapper)equipmentWrapper.hidden=!standard;
  if(equipment){equipment.disabled=!standard;equipment.required=standard;}
  for(const name of ['kitCost','margin','installationRate','engineeringRate','taxRate']){
    const control=field(name);if(!control)continue;
    control.disabled=standard;control.required=!standard;
    const wrapper=control.closest('.rate-line')||control.closest('label');if(wrapper)wrapper.hidden=standard;
  }
  const help=document.querySelector('#totalInvestmentPreview')?.nextElementSibling;
  if(help)help.textContent=standard?'Equipment cost + configuração comercial ativa + armazenamento, quando houver.':'Kit + percentuais sobre o kit + armazenamento, quando houver.';
}
field('systemType').addEventListener('change',syncSystem);
field('quoteType').addEventListener('change',syncQuoteType);
field('pricingMode').addEventListener('change',()=>{syncPricingMode();updateInvestmentPreview();});
setupLocalities();
syncQuoteType();
for(const name of ['tariff','hsp','performance','kitCost','margin','installationRate','engineeringRate','taxRate','energyInflation']){
  field(name).required=true;
  field(name).min=['hsp','performance'].includes(name)?'0.01':'0';
}
field('performance').max='1';
field('hsp').step='any';
field('installationRate').step='any';
field('hsp').addEventListener('input',()=>{hspSourceLabel='Valor editado manualmente';setHspStatus('HSP editado manualmente. A curva mensal da região permanece como referência.');});
form.addEventListener('submit',event=>event.preventDefault());
form.addEventListener('input',()=>{updateInvestmentPreview();updateDimensioningPreview();});
form.addEventListener('change',()=>{updateInvestmentPreview();updateDimensioningPreview();});
// <datalist> não abre lista no Chrome Android/Safari iOS: o <select> nativo escolhe a marca e o campo de texto guarda o valor (aceita marca fora da lista).
function syncBrandPicker(select){const value=field(select.dataset.fills).value.trim();select.value=[...select.options].some(option=>option.value===value)?value:(value?'__outra':'');}
document.querySelectorAll('select[data-fills]').forEach(select=>{
  const input=field(select.dataset.fills);
  select.addEventListener('change',()=>{if(select.value==='__outra'){input.value='';input.focus();}else input.value=select.value;});
  input.addEventListener('input',()=>syncBrandPicker(select));
});
window.addEventListener('authchanged',async event=>{
  if(!solarApi||!event.detail)return;
  try{activeCommercialConfig=await solarApi('commercial-config/active');}catch(error){activeCommercialConfig=null;}
  syncPricingMode();updateInvestmentPreview();
});

function validateStep(step){
  const controls=document.querySelectorAll(`[data-step="${step}"] input,[data-step="${step}"] select`);
  for(const input of controls){
    if(input.type==='text')input.value=input.value.trim();
    if(!input.checkValidity()){input.reportValidity();return false;}
  }
  if(step===3&&isServicesQuote()&&!selectedAdditionalServices().length){
    const input=field('serviceDismount');
    input.setCustomValidity('Selecione ao menos um serviço e informe quantidade ou valor.');
    input.reportValidity();
    input.setCustomValidity('');
    return false;
  }
  if(step===3&&field('pricingMode')?.value==='STANDARD'){
    const control=field('pricingMode'),pricing=pricingFor(values());
    const warnings=pricing?.warnings||['COMMERCIAL_CONFIG_REQUIRED'];
    if(!pricing?.pricingComplete){control.setCustomValidity('Precificação STANDARD exige revisão: '+warnings.join(', '));control.reportValidity();control.setCustomValidity('');return false;}
  }
  return true;
}

document.querySelectorAll('.nav-item').forEach(btn=>btn.addEventListener('click',()=>btn.dataset.view==='quote'?showQuoteChooser():showView(btn.dataset.view)));
document.querySelectorAll('#newQuoteTop,#heroNew,#panelNew,.openQuote').forEach(btn=>btn.addEventListener('click',showQuoteChooser));
document.querySelectorAll('[data-quote-type]').forEach(btn=>btn.addEventListener('click',()=>startQuote(btn.dataset.quoteType)));
document.querySelectorAll('.consumption').forEach(i=>i.addEventListener('input',updateAverage));
field('connection').addEventListener('change',updateAverage);
document.querySelector('#prevStep').addEventListener('click',()=>setStep(isServicesQuote()&&currentStep===3?1:Math.max(1,currentStep-1)));
document.querySelector('#nextStep').addEventListener('click',()=>{
  if(!validateStep(currentStep))return;
  if(currentStep<3){setStep(isServicesQuote()&&currentStep===1?3:currentStep+1);return;}
  lastResult=calculate(); buildProposal(lastResult); showView('proposal');
});
document.querySelector('#editQuote').addEventListener('click',()=>{
  if(window.editDisplayedBudget){window.editDisplayedBudget();return;}
  showView('quote');showQuoteForm();setStep(3);
});
document.querySelector('#printProposal').addEventListener('click',()=>window.print());
updateAverage();
updateInvestmentPreview();
updateDimensioningPreview();
const preview=new URLSearchParams(location.search).get('preview');
if(preview==='quote')showQuoteChooser();
if(preview==='proposal'){
  lastResult=calculate();
  buildProposal(lastResult);
  showView('proposal');
}
