const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {createServer}=require('../server');

test('leads das páginas públicas aparecem para a equipe com situação, responsável e histórico',async t=>{
  const dir=path.join(__dirname,'tmp','leads-'+crypto.randomUUID());fs.mkdirSync(dir,{recursive:true});
  const server=createServer({dataDir:dir});await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(async()=>{await new Promise(r=>server.close(r));fs.rmSync(dir,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+server.address().port;
  async function request(route,method='GET',data,cookie=''){
    const response=await fetch(base+'/api/'+route,{method,headers:{'Content-Type':'application/json',cookie},body:data?JSON.stringify(data):undefined});
    return {status:response.status,data:await response.json(),cookie:response.headers.get('set-cookie')?.split(';')[0]};
  }
  const portico=await request('leads','POST',{name:'Maria Souza',email:'maria@example.com',phone:'(35) 99999-1111',city:'Alfenas/MG',company:'portico',source:'portico-page'});
  assert.equal(portico.status,201);assert.match(portico.data.protocol,/^PS-/);
  const gotex=await request('leads','POST',{name:'João Lima',email:'joao@example.com',phone:'35988887777',city:'Varginha',state:'MG',company:'gotex',service:'Manutenção',notes:'Inversor desligando',privacyAccepted:true});
  assert.equal(gotex.status,201);
  assert.equal((await request('leads','POST',{name:'X',email:'invalido',city:'',company:'portico'})).status,400);
  assert.equal((await request('admin/leads')).status,401);

  const admin=(await request('auth/setup','POST',{name:'Admin',email:'admin@example.com',password:'admin-password-123'})).cookie;
  const list=await request('admin/leads','GET',null,admin);
  assert.equal(list.status,200);assert.equal(list.data.total,2);assert.equal(list.data.newCount,2);
  assert.equal(list.data.items[0].name,'João Lima');assert.equal(list.data.items[0].status,'NEW');
  assert.equal((await request('admin/leads?company=gotex','GET',null,admin)).data.total,1);
  assert.equal((await request('admin/leads?q=maria','GET',null,admin)).data.total,1);
  const mariaId=list.data.items.find(item=>item.name==='Maria Souza').id,joaoId=list.data.items.find(item=>item.name==='João Lima').id;

  const added=await request('users','POST',{name:'Vendedor',email:'seller@example.com',password:'temporary-password',role:'seller'},admin);
  const sellerId=added.data.user.id;
  let seller=(await request('login','POST',{email:'seller@example.com',password:'temporary-password'})).cookie;
  seller=(await request('auth/password','POST',{currentPassword:'temporary-password',password:'seller-password-123'},seller)).cookie;

  const other=await request('users','POST',{name:'Outro',email:'other@example.com',password:'temporary-password',role:'seller'},admin);
  const assigned=await request('admin/leads/'+joaoId,'PATCH',{assignedTo:other.data.user.id,status:'CONTACTED',note:'Ligar amanhã'},admin);
  assert.equal(assigned.status,200);assert.equal(assigned.data.status,'CONTACTED');assert.equal(assigned.data.assignedName,'Outro');
  assert.equal(assigned.data.history.length,1);assert.equal(assigned.data.history[0].note,'Ligar amanhã');

  const sellerList=await request('admin/leads','GET',null,seller);
  assert.equal(sellerList.data.total,1,'vendedor vê apenas leads livres ou próprios');
  assert.equal((await request('admin/leads/'+joaoId,'GET',null,seller)).status,404);
  assert.equal((await request('admin/leads/'+mariaId,'PATCH',{assignedTo:other.data.user.id},seller)).status,403);
  const taken=await request('admin/leads/'+mariaId,'PATCH',{assignedTo:sellerId},seller);
  assert.equal(taken.status,200);assert.equal(taken.data.assignedTo,sellerId);
  const won=await request('admin/leads/'+mariaId,'PATCH',{status:'WON'},seller);assert.equal(won.data.status,'WON');
  assert.equal((await request('admin/leads/'+mariaId,'PATCH',{status:'INVALID'},seller)).status,400);
  assert.equal((await request('admin/leads','GET',null,seller)).data.total,1);
  assert.equal((await request('admin/leads?status=OPEN','GET',null,seller)).data.total,0);
  assert.equal((await request('admin/leads?status=OPEN','GET',null,admin)).data.total,1);
});

test('administrador apaga leads (um e vários); vendedor e ids inexistentes são recusados',async t=>{
  const dir=path.join(__dirname,'tmp','leads-del-'+crypto.randomUUID());fs.mkdirSync(dir,{recursive:true});
  const server=createServer({dataDir:dir});await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const logs=[],info=console.info;console.info=(...args)=>logs.push(args.join(' '));
  t.after(async()=>{console.info=info;await new Promise(r=>server.close(r));fs.rmSync(dir,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+server.address().port;
  async function request(route,method='GET',data,cookie=''){
    const response=await fetch(base+'/api/'+route,{method,headers:{'Content-Type':'application/json',cookie},body:data?JSON.stringify(data):undefined});
    return {status:response.status,data:await response.json(),cookie:response.headers.get('set-cookie')?.split(';')[0]};
  }
  for(const name of ['Cliente TESTE 1','teste dois','Ana Real','Bruno Real'])assert.equal((await request('leads','POST',{name,email:'x@example.com',city:'Alfenas',company:'portico'})).status,201);
  const admin=(await request('auth/setup','POST',{name:'Admin',email:'admin@example.com',password:'admin-password-123'})).cookie;
  await request('users','POST',{name:'Vendedor',email:'seller@example.com',password:'temporary-password',role:'seller'},admin);
  let seller=(await request('login','POST',{email:'seller@example.com',password:'temporary-password'})).cookie;
  seller=(await request('auth/password','POST',{currentPassword:'temporary-password',password:'seller-password-123'},seller)).cookie;
  const all=(await request('admin/leads?status=','GET',null,admin)).data.items,id=name=>all.find(lead=>lead.name===name).id;

  const tests=await request('admin/leads?cleanup=test','GET',null,admin);
  assert.deepEqual(tests.data.items.map(lead=>lead.name).sort(),['Cliente TESTE 1','teste dois']);
  const {DatabaseSync}=require('node:sqlite'),raw=new DatabaseSync(path.join(dir,'contracts.sqlite'));
  try{raw.prepare('UPDATE leads SET created_at=? WHERE id=?').run(Date.now()-91*86400000,id('Bruno Real'));}finally{raw.close();}
  const old=(await request('admin/leads?cleanup=old','GET',null,admin)).data;
  assert.equal(old.total,1);assert.equal(old.items[0].name,'Bruno Real','só o lead com mais de 90 dias');

  assert.equal((await request('admin/leads','DELETE',{ids:[id('Ana Real')]},seller)).status,403,'vendedor não apaga');
  assert.equal((await request('admin/leads','DELETE',{ids:[id('Ana Real')]})).status,401);
  assert.equal((await request('admin/leads','DELETE',{ids:[]},admin)).status,400);
  const missing=await request('admin/leads','DELETE',{ids:[id('Ana Real'),'nao-existe']},admin);
  assert.equal(missing.status,404);
  assert.equal((await request('admin/leads?status=','GET',null,admin)).data.total,4,'id inexistente não apaga nenhum');

  const one=await request('admin/leads','DELETE',{ids:[id('Ana Real')]},admin);
  assert.equal(one.status,200);assert.equal(one.data.deleted,1);
  assert.equal((await request('admin/leads/'+id('Ana Real'),'GET',null,admin)).status,404);
  const many=await request('admin/leads','DELETE',{ids:tests.data.items.map(lead=>lead.id)},admin);
  assert.equal(many.status,200);assert.equal(many.data.deleted,2);
  const left=(await request('admin/leads?status=','GET',null,admin)).data;
  assert.equal(left.total,1);assert.equal(left.items[0].name,'Bruno Real');

  const deletions=logs.filter(line=>line.startsWith('[leads] apagados'));
  assert.equal(deletions.length,2);
  assert.match(deletions[1],/"protocol":"PS-/);
  assert.doesNotMatch(deletions.join('\n'),/TESTE|teste dois|x@example\.com|Ana Real/,'log sem dados pessoais');
});
