const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {createServer}=require('../server');
const Security=require('../http-security');
const Simulator=require('../simulator-service');
const {createAdmin}=require('../deploy/criar-admin');
const {runBackup}=require('../deploy/backup-db');
const {forbiddenEntries}=require('../deploy/gerar-pacote');
const {DatabaseSync}=require('node:sqlite');

const tmpDir=name=>{const dir=path.join(__dirname,'tmp',name+'-'+crypto.randomUUID());fs.mkdirSync(dir,{recursive:true});return dir;};
const fakeReq=(remoteAddress,headers={})=>({socket:{remoteAddress},headers});
const simInput={name:'Ana Silva',phone:'(48) 99999-1111',city:'Palhoça',roofType:'TILE',billAmount:'460',privacyAccepted:true};

async function start(t,options){
  const dir=tmpDir('security');
  const server=createServer({dataDir:dir,...options});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(async()=>{await new Promise(r=>server.close(r));fs.rmSync(dir,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+server.address().port;
  async function request(route,{method='GET',data,cookie='',headers={}}={}){
    const response=await fetch(base+route,{method,redirect:'manual',headers:{'Content-Type':'application/json',cookie,...headers},body:data?JSON.stringify(data):undefined});
    const type=response.headers.get('content-type')||'';
    return {status:response.status,headers:response.headers,data:type.includes('json')?await response.json():await response.text(),cookie:response.headers.get('set-cookie')};
  }
  return {request,dir};
}

test('IP real só vem de X-Forwarded-For quando a conexão é do proxy confiável',()=>{
  const proxy=Security.createProxyTrust('127.0.0.1,::1');
  assert.equal(proxy.clientIp(fakeReq('203.0.113.9',{'x-forwarded-for':'198.51.100.1'})),'203.0.113.9','cliente direto não escolhe o próprio IP');
  assert.equal(proxy.clientIp(fakeReq('127.0.0.1',{'x-forwarded-for':'198.51.100.1'})),'198.51.100.1');
  assert.equal(proxy.clientIp(fakeReq('::ffff:127.0.0.1',{'x-forwarded-for':'1.1.1.1, 198.51.100.1'})),'198.51.100.1','valor forjado à esquerda é ignorado');
  assert.equal(proxy.clientIp(fakeReq('127.0.0.1',{'x-forwarded-for':'lixo'})),'127.0.0.1');
  assert.equal(proxy.clientIp(fakeReq('127.0.0.1')),'127.0.0.1');
  const none=Security.createProxyTrust('');
  assert.equal(none.clientIp(fakeReq('127.0.0.1',{'x-forwarded-for':'198.51.100.1'})),'127.0.0.1','sem TRUST_PROXY, cabeçalho ignorado');
  assert.equal(none.forwardedProto(fakeReq('127.0.0.1',{'x-forwarded-proto':'https'})),null);
  assert.equal(proxy.forwardedProto(fakeReq('127.0.0.1',{'x-forwarded-proto':'https'})),'https');
  assert.throws(()=>Security.parsePublicFeatures('simulador,painel'),/PUBLIC_FEATURES/);
  assert.deepEqual([...Security.parsePublicFeatures('simulador')],[]);
  assert.deepEqual([...Security.parsePublicFeatures('simulador,cliente')],[],'cliente antigo no .env continua aceito');
  assert.deepEqual([...Security.parsePublicFeatures(undefined)].sort(),['diagnostico','portal']);
  assert.deepEqual([...Security.parsePublicFeatures('')].sort(),['diagnostico','portal'],'vazio (.env.example copiado) mantém o comportamento local');
});

test('produção com PUBLIC_FEATURES=simulador expõe só o simulador, a tela de login e o link do cliente',async t=>{
  const {request}=await start(t,{publicUrl:'https://simular.example.com',trustProxy:'127.0.0.1',publicFeatures:'simulador',simulatorConfig:Simulator.loadSimulatorConfig({})});
  const page=await request('/simular');
  assert.equal(page.status,200);
  const csp=page.headers.get('content-security-policy');
  assert.match(csp,/default-src 'self'/);assert.match(csp,/script-src 'self'(;|$)/);assert.match(csp,/frame-ancestors 'none'/);
  assert.equal(page.headers.get('x-content-type-options'),'nosniff');
  assert.equal(page.headers.get('x-frame-options'),'DENY');
  assert.equal(page.headers.get('referrer-policy'),'no-referrer');
  assert.match(page.headers.get('strict-transport-security'),/max-age=/);
  for(const file of ['/simulador.js','/simulador.css','/brand.css','/privacidade','/landing.css','/assets/portico-logo-horizontal-white-transparent.png','/app','/app.js','/auth-ui.js'])assert.equal((await request(file)).status,200,file);
  const root=await request('/');
  assert.equal(root.status,302);assert.equal(root.headers.get('location'),'/simular');
  const head=await request('/',{method:'HEAD'});
  assert.equal(head.status,302,'HEAD também redireciona');
  assert.equal((await request('/simular',{method:'HEAD'})).status,200);
  for(const file of ['/landing.html','/portico-solar','/gotex','/brand.js','/portico/diagnostico','/gotex/diagnostico','/portico-diagnostico.js','/.env','/.data/contracts.sqlite','/server.js','/../server.js'])assert.equal((await request(file)).status,404,file);
  assert.equal((await request('/api/leads',{method:'POST',data:{name:'Spam',email:'a@b.co',city:'X',company:'portico'}})).status,404);
  assert.equal((await request('/api/public/diagnostics',{method:'POST',data:{}})).status,404);
  assert.equal((await request('/api/public/diagnostics/config')).status,404);
  for(const file of ['/cliente.html','/cliente.js','/cliente.css'])assert.equal((await request(file)).status,200,'link do cliente sempre público: '+file);
  const unknownLink=await request('/api/public/'+'a'.repeat(43));
  assert.equal(unknownLink.status,404);assert.equal(unknownLink.data.error,'Link não encontrado.','API do cliente responde, mas só com token válido');
  assert.equal((await request('/api/public/curto')).status,404);
  for(const [route,method] of [['/api/admin/leads','GET'],['/api/admin/leads/x','PATCH'],['/api/records','GET'],['/api/records','POST'],['/api/users','GET'],['/api/users','POST'],['/api/admin/diagnostics','GET'],['/api/admin/commercial-config','GET'],['/api/admin/kits','GET'],['/api/admin/suppliers','GET'],['/api/solar/hsp?state=SC&city=Palhoça','GET'],['/api/auth/me','GET'],['/api/records/test','DELETE']]){
    assert.equal((await request(route,{method,data:method==='GET'?undefined:{}})).status,401,method+' '+route);
  }
  assert.equal((await request('/api/public/simulador/config')).status,200);
  assert.equal((await request('/api/public/simulador',{method:'POST',data:simInput})).status,201);
  const setup=await request('/api/auth/setup',{method:'POST',data:{name:'Intruso',email:'x@example.com',password:'senha-muito-longa'}});
  assert.equal(setup.status,403,'configuração inicial bloqueada com PUBLIC_URL');
  assert.equal((await request('/api/public/simulador',{method:'POST',data:simInput,headers:{origin:'https://evil.example'}})).status,403,'origem externa rejeitada');
});

test('configuração inicial pelo navegador é recusada quando o pedido passa pelo proxy',async t=>{
  const {request}=await start(t,{publicUrl:'',trustProxy:'127.0.0.1',publicFeatures:'simulador'});
  const status=await request('/api/auth/status',{headers:{'x-forwarded-for':'203.0.113.5'}});
  assert.equal(status.data.setupAllowed,false);
  const viaProxy=await request('/api/auth/setup',{method:'POST',data:{name:'Intruso',email:'x@example.com',password:'senha-muito-longa'},headers:{'x-forwarded-for':'203.0.113.5','x-forwarded-proto':'https'}});
  assert.equal(viaProxy.status,403);
  const local=await request('/api/auth/setup',{method:'POST',data:{name:'Admin',email:'admin@example.com',password:'admin-password-123'}});
  assert.equal(local.status,201,'no próprio computador continua possível');
});

test('cookie de sessão: HttpOnly e SameSite sempre; Secure com HTTPS via proxy confiável',async t=>{
  const {request}=await start(t,{publicUrl:'',trustProxy:'127.0.0.1',publicFeatures:'simulador'});
  const setup=await request('/api/auth/setup',{method:'POST',data:{name:'Admin',email:'admin@example.com',password:'admin-password-123'}});
  assert.match(setup.cookie,/HttpOnly/);assert.match(setup.cookie,/SameSite=Strict/);assert.doesNotMatch(setup.cookie,/Secure/);
  const login=await request('/api/login',{method:'POST',data:{email:'admin@example.com',password:'admin-password-123'},headers:{'x-forwarded-proto':'https','x-forwarded-for':'203.0.113.7'}});
  assert.equal(login.status,200);assert.match(login.cookie,/; Secure/);assert.match(login.cookie,/HttpOnly/);
  assert.match(login.headers.get('strict-transport-security'),/max-age/);
  const untrusted=await start(t,{publicUrl:'',trustProxy:'',publicFeatures:'simulador'});
  await untrusted.request('/api/auth/setup',{method:'POST',data:{name:'Admin',email:'admin@example.com',password:'admin-password-123'}});
  const spoofed=await untrusted.request('/api/login',{method:'POST',data:{email:'admin@example.com',password:'admin-password-123'},headers:{'x-forwarded-proto':'https'}});
  assert.equal(spoofed.status,200);assert.doesNotMatch(spoofed.cookie,/Secure/,'X-Forwarded-Proto de origem não confiável é ignorado');
  assert.equal(spoofed.headers.get('strict-transport-security'),null);
  const withPublicUrl=await start(t,{publicUrl:'https://simular.example.com',trustProxy:'',publicFeatures:'simulador'});
  await createAdmin(withPublicUrl.dir,{name:'Admin',email:'admin@example.com',password:'admin-password-123'});
  const secure=await withPublicUrl.request('/api/login',{method:'POST',data:{email:'admin@example.com',password:'admin-password-123'}});
  assert.equal(secure.status,200);assert.match(secure.cookie,/; Secure/);
});

test('limites por IP usam o IP real informado pelo proxy confiável',async t=>{
  const {request}=await start(t,{publicUrl:'',trustProxy:'127.0.0.1',publicFeatures:'simulador',simulatorConfig:Simulator.loadSimulatorConfig({},{rateLimitPerIp:2})});
  const from=ip=>({'x-forwarded-for':ip});
  assert.equal((await request('/api/public/simulador',{method:'POST',data:simInput,headers:from('198.51.100.1')})).status,201);
  assert.equal((await request('/api/public/simulador',{method:'POST',data:simInput,headers:from('198.51.100.1')})).status,201);
  assert.equal((await request('/api/public/simulador',{method:'POST',data:simInput,headers:from('198.51.100.1')})).status,429);
  assert.equal((await request('/api/public/simulador',{method:'POST',data:simInput,headers:from('198.51.100.2')})).status,201,'outro visitante não é bloqueado');
  for(let attempt=0;attempt<10;attempt++)assert.equal((await request('/api/login',{method:'POST',data:{email:'x@example.com',password:'errada-123456'},headers:from('198.51.100.3')})).status,401);
  assert.equal((await request('/api/login',{method:'POST',data:{email:'x@example.com',password:'errada-123456'},headers:from('198.51.100.3')})).status,429);
  assert.equal((await request('/api/login',{method:'POST',data:{email:'x@example.com',password:'errada-123456'},headers:from('198.51.100.4')})).status,401);
});

test('formulário público de leads tem limite por IP quando o portal está ativo',async t=>{
  const {request}=await start(t,{publicUrl:'',trustProxy:'127.0.0.1'});
  const lead={name:'Maria',email:'maria@example.com',city:'Florianópolis',company:'portico'};
  for(let index=0;index<10;index++)assert.equal((await request('/api/leads',{method:'POST',data:lead,headers:{'x-forwarded-for':'198.51.100.8'}})).status,201);
  assert.equal((await request('/api/leads',{method:'POST',data:lead,headers:{'x-forwarded-for':'198.51.100.8'}})).status,429);
  assert.equal((await request('/')).status,200,'sem PUBLIC_FEATURES o portal continua como antes');
});

test('criar-admin exige senha forte, não sobrescreve contas e permite entrar',async t=>{
  const {request,dir}=await start(t,{publicUrl:'https://simular.example.com',publicFeatures:'simulador'});
  await assert.rejects(createAdmin(dir,{name:'Admin',email:'admin@example.com',password:'curta'}),/10 a 200/);
  await assert.rejects(createAdmin(dir,{name:'',email:'admin@example.com',password:'admin-password-123'}),/nome/);
  const created=await createAdmin(dir,{name:'Admin',email:'Admin@Example.com',password:'admin-password-123'});
  assert.equal(created.email,'admin@example.com');
  await assert.rejects(createAdmin(dir,{name:'Outro',email:'outro@example.com',password:'admin-password-123'}),/--adicional/);
  await assert.rejects(createAdmin(dir,{name:'Admin',email:'admin@example.com',password:'admin-password-123',additional:true}),/e-mail/);
  await createAdmin(dir,{name:'Outro',email:'outro@example.com',password:'outra-senha-1234',additional:true});
  const login=await request('/api/login',{method:'POST',data:{email:'admin@example.com',password:'admin-password-123'}});
  assert.equal(login.status,200);assert.equal(login.data.user.role,'admin');
  const cookie=login.cookie.split(';')[0];
  assert.equal((await request('/api/users',{cookie})).data.length,2);
});

test('backup diário usa a API de backup do SQLite e guarda 14 dias',async t=>{
  const {request,dir}=await start(t,{publicFeatures:'simulador',simulatorConfig:Simulator.loadSimulatorConfig({})});
  assert.equal((await request('/api/public/simulador',{method:'POST',data:simInput})).status,201);
  const backupDir=path.join(dir,'backups');fs.mkdirSync(backupDir);
  const old=path.join(backupDir,'contracts-20260101-031500.sqlite'),recent=path.join(backupDir,'contracts-20261201-031500.sqlite'),other=path.join(backupDir,'notas.txt');
  const strayShm=path.join(backupDir,'contracts-20261130-031500.sqlite-shm');
  for(const file of [old,recent,other,strayShm])fs.writeFileSync(file,'x');
  const now=new Date('2026-12-07T03:15:00Z');
  fs.utimesSync(old,new Date('2026-11-01'),new Date('2026-11-01'));
  fs.utimesSync(recent,new Date('2026-12-01'),new Date('2026-12-01'));
  fs.utimesSync(other,new Date('2026-01-01'),new Date('2026-01-01'));
  const result=await runBackup({dataDir:dir,backupDir,keepDays:14,now});
  assert.ok(fs.existsSync(result.target));
  assert.ok(!fs.existsSync(result.target+'-wal')&&!fs.existsSync(result.target+'-shm'),'cópia em arquivo único, sem -wal/-shm');
  assert.deepEqual(result.removed,['contracts-20260101-031500.sqlite']);
  assert.ok(fs.existsSync(recent));
  assert.ok(!fs.existsSync(strayShm),'resto -shm sem o arquivo principal é apagado');assert.ok(fs.existsSync(other),'só apaga arquivos de backup');
  const copy=new DatabaseSync(result.target,{readOnly:true});
  try{assert.equal(copy.prepare("SELECT count(*) AS n FROM leads WHERE source='simulador'").get().n,1);}finally{copy.close();}
  await assert.rejects(runBackup({dataDir:path.join(dir,'nada'),backupDir}),/não encontrado/);
});

test('pacote de implantação nunca leva .env, .data ou node_modules',()=>{
  assert.deepEqual(forbiddenEntries(['server.js','.env.example','deploy/producao.env.example','README.md']),[]);
  assert.deepEqual(forbiddenEntries(['.env','.env.production','.data/contracts.sqlite','node_modules/x/index.js','deploy/.env','backup.sqlite-wal','tests/tmp/a']),['.env','.env.production','.data/contracts.sqlite','node_modules/x/index.js','deploy/.env','backup.sqlite-wal','tests/tmp/a']);
});
