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
  // Carro elétrico: padrões vêm do servidor (SIMULADOR_VE_*); estes valem até a configuração chegar.
  let evConfig={maxVehicles:3,defaultKmPerMonth:1000,maxKmPerMonth:10000,kwhPer100Km:16,minKwhPer100Km:8,maxKwhPer100Km:40,chargingLossRate:0.1,combustionKmPerLiter:11};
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
    if(config.electricVehicle){evConfig=config.electricVehicle;form.elements.evKwhPer100Km.placeholder=num(evConfig.kwhPer100Km);syncEvKm();}
    fillCities();syncFields();syncCompany();
  }).catch(()=>{status.className='form-status error';status.textContent='Não foi possível carregar as cidades. Recarregue a página.';});
  form.elements.region.addEventListener('change',()=>{fillCities();syncCompany();});

  // Um campo de km/mês por veículo, com o padrão preenchido; mantém o que o cliente já digitou.
  function syncEvKm(){
    const list=$('#evKmList'),count=Number(form.elements.evCount.value)||1,previous=[...list.querySelectorAll('input')].map(input=>input.value);
    list.replaceChildren(...Array.from({length:count},(_,index)=>{
      const label=document.createElement('label'),input=document.createElement('input'),help=document.createElement('small');
      label.append(count>1?`Km rodados por mês, carro ${index+1}`:'Km rodados por mês');
      Object.assign(input,{name:'evKm',inputMode:'numeric',value:previous[index]??String(evConfig.defaultKmPerMonth),maxLength:6});
      help.textContent=index?'':`Média de uso do carro. Se não souber, deixe ${num(evConfig.defaultKmPerMonth)} km (cerca de 33 km por dia).`;
      label.append(input,help);return label;
    }));
  }
  form.elements.evCount.addEventListener('change',syncEvKm);
  syncEvKm();

  function syncFields(){
    $('#evFields').classList.toggle('sim-hidden',!form.elements.includeEv.checked);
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
    if(f.includeEv.checked){
      for(const input of form.querySelectorAll('input[name="evKm"]')){const km=Number(input.value.trim().replace(/\./g,''));mark(input,!/^\s*\d[\d.]*\s*$/.test(input.value)||!(km>=1&&km<=evConfig.maxKmPerMonth));}
      const kwh=f.evKwhPer100Km.value.trim().replace(',','.');
      mark(f.evKwhPer100Km,!!kwh&&!(Number(kwh)>=evConfig.minKwhPer100Km&&Number(kwh)<=evConfig.maxKwhPer100Km));
    }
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
      ...(mode==='bill'?{billAmount:f.billAmount.value}:{consumptionKwh:f.consumptionKwh.value}),
      ...(f.includeEv.checked?{electricVehicles:{count:Number(f.evCount.value),kmPerMonth:[...form.querySelectorAll('input[name="evKm"]')].map(input=>input.value),kwhPer100Km:f.evKwhPer100Km.value}}:{})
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
    renderEv(s);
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

  // Lado a lado: sistema só da casa e com o(s) carro(s), e a gasolina que deixa de comprar.
  function renderEv(s){
    const ev=s.electricVehicles,box=$('#simEvResult');
    box.classList.toggle('sim-hidden',!ev);
    if(!ev)return;
    const range=r=>r?`${brl(r.min)} a ${brl(r.max)}`:'Faixa de preço pelo WhatsApp';
    const plural=ev.count>1?'carros':'carro';
    out('evSummary').textContent=`${ev.count} ${plural}, ${ev.kmPerMonth.map(km=>num(km)).join(' + ')} km/mês: cerca de ${num(ev.monthlyKwh)} kWh/mês para carregar em casa (${num(ev.kwhPer100Km,1)} kWh/100 km + ${num(ev.chargingLossRate*100)}% de perdas na recarga). Consumo total considerado: ${num(s.totalConsumptionKwh)} kWh/mês.`;
    out('homeKwp').textContent=`${num(ev.homeOnly.installedKwp,2)} kWp`;
    out('homeModules').textContent=`${ev.homeOnly.moduleCount} módulos de ${ev.homeOnly.modulePowerWp} W`;
    out('homePrice').textContent=range(ev.homeOnly.priceRange);
    out('evKwp').textContent=`${num(ev.withVehicles.installedKwp,2)} kWp`;
    out('evModules').textContent=`${ev.withVehicles.moduleCount} módulos (+${ev.extraModules})`;
    out('evPrice').textContent=range(ev.withVehicles.priceRange);
    const f=ev.fuel;
    out('fuelCost').textContent=f.monthlyCost===null?'—':`${brl(f.monthlyCost)}/mês`;
    out('fuelDetail').textContent=f.monthlyCost===null?'':`${num(ev.totalKmPerMonth)} km ÷ ${num(f.kmPerLiter)} km/L × R$ ${num(f.gasolinePricePerLiter,2)}/L (${f.source}${f.date?', '+f.date:''})`;
    out('solarCost').textContent=`${brl(ev.solarChargingMonthlyCost)}/mês`;
    out('gridCost').textContent=`Sem solar, a recarga somaria cerca de ${brl(ev.gridChargingMonthlyCost)}/mês na conta. Com o sistema maior, sobra só o Fio B da energia usada à noite.`;
    out('fuelSavings').textContent=ev.monthlyFuelSavings===null?'—':`${brl(ev.monthlyFuelSavings)}/mês`;
    out('fuelPayback').textContent=ev.extraPaybackYears?`O acréscimo de ${brl(ev.extraPriceRange.min)} a ${brl(ev.extraPriceRange.max)} no sistema se paga em ${num(ev.extraPaybackYears.min,1)} a ${num(ev.extraPaybackYears.max,1)} anos só com a gasolina.`:(ev.annualFuelSavings?`Cerca de ${brl(ev.annualFuelSavings)} por ano.`:'');
    out('evNote').textContent=`Estimativa: compara com um carro a gasolina de ${num(f.kmPerLiter)} km/L e considera a recarga em casa. O consumo real depende do modelo, do trajeto e do jeito de dirigir; o preço da gasolina muda toda semana.`;
  }

  // Avaliações do Google (arquivo no servidor; o navegador não fala com o Google).
  // Praça sem avaliações próprias (ou sem praça escolhida) recebe as de MG, com rótulo.
  // Todo texto do cliente entra por textContent.
  const reviewsBox=$('#simReviews'),reviewsCache=new Map();
  let reviewsRequest=0;
  function loadReviews(){
    const region=form.elements.region.value,ticket=++reviewsRequest;
    if(!reviewsCache.has(region))reviewsCache.set(region,fetch('/api/public/simulador/avaliacoes?praca='+encodeURIComponent(region)).then(response=>response.ok?response.json():null).catch(()=>null));
    reviewsCache.get(region).then(data=>{if(ticket===reviewsRequest)renderReviews(data);});
  }
  function renderReviews(data){
    if(!data||!Array.isArray(data.reviews)||!data.reviews.length){reviewsBox.classList.add('sim-hidden');return;}
    const label=$('#simReviewsLabel');
    label.textContent=data.foreign?data.label:'';
    label.classList.toggle('sim-hidden',!data.foreign);
    const stars=$('#simReviewsStars'),score=$('#simReviewsScore');
    const total=`${num(data.total)} ${data.total===1?'avaliação':'avaliações'} no Google`;
    stars.classList.toggle('sim-hidden',data.rating===null);
    if(data.rating!==null){
      stars.setAttribute('aria-label',`Nota ${num(data.rating,1)} de 5`);
      stars.firstElementChild.style.width=`${data.rating/5*100}%`;
    }
    score.textContent=data.rating!==null?`${num(data.rating,1)} de 5, ${total}`:total;
    $('#simReviewsList').replaceChildren(...data.reviews.map(review=>{
      const item=document.createElement('li'),head=document.createElement('div'),author=document.createElement('strong'),meta=document.createElement('span'),text=document.createElement('p');
      const stars=document.createElement('span');
      stars.className='sim-review-stars';stars.setAttribute('role','img');stars.setAttribute('aria-label',`${review.stars} de 5 estrelas`);
      stars.textContent='★'.repeat(review.stars)+'☆'.repeat(5-review.stars);
      author.textContent=review.author;
      meta.textContent=review.monthYear;
      head.className='sim-review-head';head.append(author,stars,meta);
      text.className='sim-review-text';text.textContent=review.text;
      item.className='sim-review';item.append(head,text);
      return item;
    }));
    const all=$('#simReviewsAll');
    if(data.googleUrl){all.href=data.googleUrl;all.classList.remove('sim-hidden');}else all.classList.add('sim-hidden');
    reviewsBox.classList.remove('sim-hidden');
    // Textos longos ficam recolhidos em poucas linhas, com "Ler mais".
    for(const text of reviewsBox.querySelectorAll('.sim-review-text')){
      if(text.scrollHeight<=text.clientHeight+1)continue;
      const more=document.createElement('button');
      more.type='button';more.className='sim-review-more';more.textContent='Ler mais';more.setAttribute('aria-expanded','false');
      more.addEventListener('click',()=>{const open=text.classList.toggle('is-open');more.textContent=open?'Ler menos':'Ler mais';more.setAttribute('aria-expanded',String(open));});
      text.after(more);
    }
  }
  form.elements.region.addEventListener('change',loadReviews);
  loadReviews();

  $('#simAgain').addEventListener('click',()=>{
    result.classList.add('sim-hidden');
    form.classList.remove('sim-hidden');
    form.scrollIntoView({behavior:'smooth',block:'start'});
  });
})();
