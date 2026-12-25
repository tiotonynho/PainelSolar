const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {createLeadNotifier,intlPhone}=require('../lead-notifier');
const {createServer}=require('../server');

const env={RESEND_API_KEY:'re_test',NOTIFICACAO_EMAIL_PARA:'dono@example.com',CALLMEBOT_APIKEY_SC:'111',CALLMEBOT_APIKEY_MG:'222',
  SIMULADOR_SC_WHATSAPP:'48991601152',NOTIFICACAO_WHATSAPP_MG:'35984092508',PUBLIC_URL:'https://painelsolarbr.com.br'};
const lead=state=>({protocol:'PS-2026-ABC123',name:'Maria',phone:'48 99999-0000',city:'Florianópolis',state,region:'Grande Florianópolis',service:'Simulador solar'});
function recorder(respond=()=>({ok:true,status:200})){
  const calls=[];
  return {calls,fetchImpl:async(url,options={})=>{calls.push({url,options});return respond(url,options);}};
}
const whatsappTo=calls=>calls.filter(c=>c.url.includes('callmebot')).map(c=>new URL(c.url).searchParams.get('phone')).sort();

test('aviso de lead: email e WhatsApp da praça certa; sem praça vai para as duas',async()=>{
  assert.equal(intlPhone('48991601152'),'+5548991601152');assert.equal(intlPhone('5535984092508'),'+5535984092508');assert.equal(intlPhone(''),'');
  for(const [state,expected] of [['MG',['+5535984092508']],['SC',['+5548991601152']],['',['+5535984092508','+5548991601152']],['RS',['+5535984092508','+5548991601152']]]){
    const {calls,fetchImpl}=recorder();
    await createLeadNotifier({env,fetchImpl}).notify(lead(state));
    assert.deepEqual(whatsappTo(calls),expected,state);
    const email=calls.find(c=>c.url==='https://api.resend.com/emails');
    assert.equal(email.options.headers.Authorization,'Bearer re_test');
    const body=JSON.parse(email.options.body);
    assert.deepEqual(body.to,['dono@example.com']);
    assert.match(body.text,/PS-2026-ABC123/);assert.match(body.text,/https:\/\/painelsolarbr\.com\.br\/app/);
  }
});

test('aviso de lead: canal sem chave fica desligado',async()=>{
  const {calls,fetchImpl}=recorder();
  const notifier=createLeadNotifier({env:{SIMULADOR_SC_WHATSAPP:'48991601152',NOTIFICACAO_EMAIL_PARA:'dono@example.com'},fetchImpl});
  assert.equal(notifier.enabled,false);
  await notifier.notify(lead('SC'));
  assert.equal(calls.length,0);
  assert.throws(()=>createLeadNotifier({env:{WHATSAPP_TRANSPORTE:'nao-existe'}}),/WHATSAPP_TRANSPORTE/);
});

test('aviso de lead: falha ou demora num canal não impede os outros e nunca rejeita',async()=>{
  const logs=[],{calls,fetchImpl}=recorder((url,{signal})=>{
    if(url.includes('resend'))return {ok:false,status:403,text:async()=>'{"message":"domain not verified"}'};
    if(url.includes('phone=%2B5548'))return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason)));
    return {ok:true,status:200};
  });
  await createLeadNotifier({env,fetchImpl,log:line=>logs.push(line),timeoutMs:50}).notify(lead(''));
  assert.equal(calls.length,3);
  assert.equal(logs.length,2);
  assert.ok(logs.some(line=>/email falhou para PS-2026-ABC123: Resend respondeu 403: .*domain not verified/.test(line)));
  assert.ok(logs.some(line=>/whatsapp SC falhou/.test(line)));
});

test('aviso de lead: o lead é gravado e respondido mesmo com o aviso travado ou falhando',async t=>{
  const dir=path.join(__dirname,'tmp','notifier-'+crypto.randomUUID());fs.mkdirSync(dir,{recursive:true});
  const received=[];
  const server=createServer({dataDir:dir,leadNotifier:{notify:data=>{received.push(data);return new Promise(()=>{});}}});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(async()=>{await new Promise(r=>server.close(r));fs.rmSync(dir,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+server.address().port;
  const response=await fetch(base+'/api/leads',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:'João Lima',email:'joao@example.com',phone:'35988887777',city:'Varginha',state:'MG',company:'portico'})});
  assert.equal(response.status,201);
  const {protocol}=await response.json();
  await new Promise(r=>setImmediate(r));
  assert.equal(received.length,1);
  assert.equal(received[0].protocol,protocol);assert.equal(received[0].state,'MG');assert.equal(received[0].name,'João Lima');
  assert.equal(received[0].notes,undefined,'as notas completas não saem no aviso');
});
