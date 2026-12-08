(()=>{
  const form=document.querySelector('#simForm');
  const status=document.querySelector('#simStatus');
  const result=document.querySelector('#simResult');
  const button=form.querySelector('.sim-submit');
  const $=selector=>document.querySelector(selector);
  const out=name=>result.querySelector(`[data-out="${name}"]`);
  const brl=value=>value.toLocaleString('pt-BR',{style:'currency',currency:'BRL',minimumFractionDigits:0,maximumFractionDigits:0});
  const num=(value,digits=0)=>value.toLocaleString('pt-BR',{minimumFractionDigits:digits,maximumFractionDigits:digits});

  // Cidades por região vêm de /api/public/simulador/config (lista configurável no servidor).
  let regions=[],footerText='';
  // Identificação da empresa: em SC, a marca Pórtico é operada pela GoTex IT Ltda (CDC).
  const controllerDefault=$('#simController').textContent;
  function syncCompany(){
    const region=regions.find(item=>item.id===form.elements.region.value);
    const company=region?.company;
    $('#simController').textContent=company?`${company.legalName}${company.cnpj?`, CNPJ ${company.cnpj}`:''}`:controllerDefault;
    if(footerText)$('#simFooterCompany').textContent=company?company.identification:footerText;
  }
  function fillCities(){
    const city=form.elements.city,region=regions.find(item=>item.id===form.elements.region.value),previous=city.value;
    city.replaceChildren(new Option(region?'Selecione':'Escolha a região primeiro',''));
    if(region){for(const name of region.cities)city.add(new Option(name,name));city.add(new Option('Outra cidade','Outra'));}
    city.disabled=!region;
    if(region&&[...city.options].some(option=>option.value===previous))city.value=previous;
  }
  fetch('/api/public/simulador/config').then(response=>response.ok?response.json():Promise.reject()).then(config=>{
    regions=config.regions||[];
    const select=form.elements.region,current=select.value;
    select.replaceChildren(new Option('Selecione',''),...regions.map(region=>new Option(`${region.label} (${region.state})`,region.id)));
    if(regions.some(region=>region.id===current))select.value=current;
    footerText=config.footer||$('#simFooterCompany').textContent;
    fillCities();syncFields();syncCompany();
  }).catch(()=>{status.className='form-status error';status.textContent='Não foi possível carregar as cidades. Recarregue a página.';});
  form.elements.region.addEventListener('change',()=>{fillCities();syncCompany();});

  function syncFields(){
    const mode=form.elements.inputMode.value;
    $('#billField').classList.toggle('sim-hidden',mode!=='bill');
    $('#kwhField').classList.toggle('sim-hidden',mode!=='kwh');
    $('#otherCityField').classList.toggle('sim-hidden',form.elements.city.value!=='Outra');
  }
  form.addEventListener('change',syncFields);
  syncFields();

  function maskPhone(value){
    const d=value.replace(/\D/g,'').slice(0,11);
    if(d.length<=2)return d;
    if(d.length<=6)return `(${d.slice(0,2)}) ${d.slice(2)}`;
    if(d.length<=10)return `(${d.slice(0,2)}) ${d.slice(2,6)}-${d.slice(6)}`;
    return `(${d.slice(0,2)}) ${d.slice(2,7)}-${d.slice(7)}`;
  }
  form.elements.phone.addEventListener('input',event=>{event.target.value=maskPhone(event.target.value);});

  function clientErrors(){
    const f=form.elements,errors=[];
    const mark=(el,bad)=>{el.setAttribute('aria-invalid',bad?'true':'false');if(bad)errors.push(el);};
    mark(f.name,f.name.value.trim().length<2);
    mark(f.phone,f.phone.value.replace(/\D/g,'').length<10);
    mark(f.region,!f.region.value);
    mark(f.city,!f.city.value);
    mark(f.otherCity,f.city.value==='Outra'&&f.otherCity.value.trim().length<2);
    const mode=f.inputMode.value,field=mode==='bill'?f.billAmount:f.consumptionKwh;
    mark(field,!/^\s*\d[\d.,]*\s*$/.test(field.value));
    mark(f.roofType,!f.roofType.value);
    return errors;
  }

  form.addEventListener('submit',async event=>{
    event.preventDefault();
    status.className='form-status';
    const errors=clientErrors();
    if(errors.length){status.className='form-status error';status.textContent='Confira os campos destacados.';errors[0].focus();return;}
    if(!form.elements.privacyAccepted.checked){status.className='form-status error';status.textContent='Para continuar, confirme que concorda com o uso dos dados.';form.elements.privacyAccepted.focus();return;}
    const f=form.elements,mode=f.inputMode.value;
    const payload={
      name:f.name.value,phone:f.phone.value,region:f.region.value,city:f.city.value,otherCity:f.otherCity.value,
      roofType:f.roofType.value,connectionType:f.connectionType.value,wantsBattery:f.wantsBattery.checked,privacyAccepted:true,website:f.website.value,
      ...(mode==='bill'?{billAmount:f.billAmount.value}:{consumptionKwh:f.consumptionKwh.value})
    };
    button.disabled=true;status.textContent='Calculando sua simulação…';
    try{
      const response=await fetch('/api/public/simulador',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
      const data=await response.json();
      if(!response.ok)throw new Error(data.error||'Não foi possível simular agora. Tente novamente.');
      status.textContent='';
      render(data);
    }catch(error){status.className='form-status error';status.textContent=error.message;}
    finally{button.disabled=false;}
  });

  function render(data){
    const s=data.simulation;
    out('kwp').textContent=`${num(s.installedKwp,2)} kWp`;
    out('modules').textContent=`${s.moduleCount} × ${s.modulePowerWp} W`;
    out('generation').textContent=`${num(s.monthlyGenerationKwh)} kWh`;
    out('monthlySavings').textContent=brl(s.monthlySavings);
    out('annualSavings').textContent=brl(s.annualSavings);
    out('payback').textContent=s.paybackYears?`${num(s.paybackYears.min,1)} a ${num(s.paybackYears.max,1)} anos`:'Na visita técnica';
    const price=out('price');
    price.classList.toggle('sim-muted',!s.priceRange);
    price.textContent=s.priceRange?`${brl(s.priceRange.min)} a ${brl(s.priceRange.max)}`:'Informamos a faixa de investimento pelo WhatsApp, junto com a análise do seu imóvel.';
    out('tariff').textContent=`tarifa de referência de R$ ${num(s.tariffPerKwh,2)}/kWh${s.distributorName?` (${s.distributorName})`:''}, com ligação ${({MONOPHASIC:'monofásica',BIPHASIC:'bifásica',TRIPHASIC:'trifásica'})[s.connectionType]}`;
    out('fioB').textContent=s.fioB.applied?`A economia já desconta o Fio B (Lei 14.300) sobre a energia injetada na rede: cerca de ${brl(s.fioB.monthlyCost)}/mês.`:'A economia ainda não desconta o Fio B (Lei 14.300), que reduz um pouco o valor real.';
    $('#simCompany').textContent=s.company?`Fornecedor: ${s.company.identification}.`:'';
    $('#simBatteryNote').classList.toggle('sim-hidden',!s.wantsBattery);
    const whatsapp=$('#simWhatsapp');
    if(data.whatsappUrl){whatsapp.href=data.whatsappUrl;whatsapp.classList.remove('sim-hidden');}
    else whatsapp.classList.add('sim-hidden');
    $('#simProtocol').textContent=`Protocolo ${data.protocol} · ${data.whatsappUrl?'Se preferir, nossa equipe também pode chamar você.':'Nossa equipe vai chamar você no WhatsApp informado.'}`;
    form.classList.add('sim-hidden');
    result.classList.remove('sim-hidden');
    result.focus();
    result.scrollIntoView({behavior:'smooth',block:'start'});
  }

  $('#simAgain').addEventListener('click',()=>{
    result.classList.add('sim-hidden');
    form.classList.remove('sim-hidden');
    form.scrollIntoView({behavior:'smooth',block:'start'});
  });
})();
