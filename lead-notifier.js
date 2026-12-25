// Aviso de lead novo por email (Resend) e WhatsApp (CallMeBot). Sem dependências: usa o fetch do Node.
// Regras (docs/notificacao-leads.md): o lead já está gravado quando isto corre; cada canal tem
// try/catch e timeout próprios; canal sem chave fica desligado; erros só vão para o log.
const REGIONS=['SC','MG'];

const text=value=>String(value??'').trim();
// Erro HTTP com o motivo devolvido pelo serviço (ex.: domínio não verificado no Resend), curto, para o log.
const httpError=async(service,response)=>new Error(service+' respondeu '+response.status+': '+(await response.text().catch(()=>'')).replace(/\s+/g,' ').slice(0,300));
// "48991601152" ou "5548991601152" -> "+5548991601152".
const intlPhone=value=>{const digits=text(value).replace(/\D/g,'');return digits?'+'+(digits.startsWith('55')&&digits.length>=12?digits:'55'+digits):'';};

// Transportes de WhatsApp: (destino, mensagem, {fetchImpl, signal}) => Promise.
// ponytail: só CallMeBot (fase 1). A fase 2 (Cloud API da Meta) entra aqui como outro transporte,
// escolhido por WHATSAPP_TRANSPORTE, sem mexer no resto.
const whatsappTransports={
  async callmebot({phone,apiKey},message,{fetchImpl,signal}){
    const url='https://api.callmebot.com/whatsapp.php?phone='+encodeURIComponent(phone)+'&text='+encodeURIComponent(message)+'&apikey='+encodeURIComponent(apiKey);
    const response=await fetchImpl(url,{signal});
    if(!response.ok)throw await httpError('CallMeBot',response);
  }
};

function buildMessage(lead,publicUrl){
  const place=[lead.city,lead.state].filter(Boolean).join('/')+(lead.region?' ('+lead.region+')':'');
  return [
    'Novo lead '+lead.protocol,
    'Nome: '+lead.name,
    lead.phone&&'WhatsApp/telefone: '+lead.phone,
    lead.email&&'Email: '+lead.email,
    'Cidade: '+place,
    lead.service&&'Serviço: '+lead.service,
    publicUrl&&'Painel: '+publicUrl.replace(/\/+$/,'')+'/app'
  ].filter(Boolean).join('\n');
}

function createLeadNotifier({env=process.env,fetchImpl=(...args)=>fetch(...args),log=console.error,timeoutMs=8000}={}){
  const emailTo=text(env.NOTIFICACAO_EMAIL_PARA).split(',').map(text).filter(Boolean);
  const email=text(env.RESEND_API_KEY)&&emailTo.length?{apiKey:text(env.RESEND_API_KEY),from:text(env.NOTIFICACAO_EMAIL_DE)||'leads@painelsolarbr.com.br',to:emailTo}:null;
  const transportName=text(env.WHATSAPP_TRANSPORTE)||'callmebot',transport=whatsappTransports[transportName];
  if(!transport)throw new Error('WHATSAPP_TRANSPORTE inválido: '+transportName);
  // Destino por praça: NOTIFICACAO_WHATSAPP_<UF>, ou o número do botão do simulador. Sem apikey = praça desligada.
  const whatsapp={};
  for(const region of REGIONS){
    const phone=intlPhone(env['NOTIFICACAO_WHATSAPP_'+region]||env['SIMULADOR_'+region+'_WHATSAPP']),apiKey=text(env['CALLMEBOT_APIKEY_'+region]);
    if(phone&&apiKey)whatsapp[region]={phone,apiKey};
  }
  const publicUrl=text(env.PUBLIC_URL);

  async function attempt(channel,protocol,send){
    try{await send(AbortSignal.timeout(timeoutMs));}
    catch(error){log('[aviso de lead] '+channel+' falhou para '+protocol+': '+(error?.message||error));}
  }

  // Nunca rejeita: devolve quando todos os canais terminaram (útil nos testes).
  async function notify(lead){
    const message=buildMessage(lead,publicUrl),jobs=[];
    if(email)jobs.push(attempt('email',lead.protocol,async signal=>{
      const response=await fetchImpl('https://api.resend.com/emails',{method:'POST',signal,
        headers:{'Authorization':'Bearer '+email.apiKey,'Content-Type':'application/json'},
        body:JSON.stringify({from:email.from,to:email.to,subject:'Novo lead '+lead.protocol+(lead.region?' · '+lead.region:''),text:message})});
      if(!response.ok)throw await httpError('Resend',response);
    }));
    // SC ou MG vai para a praça; vazio ou outra UF vai para as duas.
    const state=text(lead.state).toUpperCase(),targets=REGIONS.includes(state)?[state]:REGIONS;
    for(const region of targets)if(whatsapp[region])jobs.push(attempt('whatsapp '+region,lead.protocol,signal=>transport(whatsapp[region],message,{fetchImpl,signal})));
    await Promise.all(jobs);
  }
  return {notify,enabled:!!email||Object.keys(whatsapp).length>0};
}

module.exports={createLeadNotifier,buildMessage,intlPhone};
