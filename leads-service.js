const crypto=require('node:crypto');

const LEAD_STATUSES=['NEW','CONTACTED','QUALIFIED','PROPOSAL_SENT','WON','LOST'];
const COMPANIES=['portico','gotex'];
const OLD_LEAD_DAYS=90;

// notifier: opcional (lead-notifier.js). Avisa do lead novo depois de gravado, sem atrasar a resposta.
function createLeadService(db,{notifier}={}){
  db.exec('CREATE TABLE IF NOT EXISTS leads (id TEXT PRIMARY KEY,name TEXT NOT NULL,email TEXT NOT NULL,phone TEXT,city TEXT NOT NULL,state TEXT,company TEXT NOT NULL DEFAULT \'portico\',service TEXT,notes TEXT,source TEXT,protocol TEXT,created_at INTEGER NOT NULL,ip TEXT)');
  const columns=db.prepare('PRAGMA table_info(leads)').all().map(column=>column.name);
  const addColumn=(name,definition)=>{if(!columns.includes(name))db.exec('ALTER TABLE leads ADD COLUMN '+name+' '+definition);};
  addColumn('company',"TEXT NOT NULL DEFAULT 'portico'");
  addColumn('state','TEXT');
  addColumn('service','TEXT');
  addColumn('notes','TEXT');
  addColumn('source','TEXT');
  addColumn('protocol','TEXT');
  addColumn('status',"TEXT NOT NULL DEFAULT 'NEW'");
  addColumn('assigned_to','TEXT');
  addColumn('history',"TEXT NOT NULL DEFAULT '[]'");
  addColumn('updated_at','INTEGER');
  // Praça de atendimento (ex.: "Sul de Minas"), preenchida pelo simulador.
  addColumn('region','TEXT');
  // Empresa que responde pelo atendimento (razão social e CNPJ), gravada pelo simulador:
  // GoTex IT Ltda em SC, Pórtico Solar Energy em MG. Vazia nos leads antigos.
  addColumn('responsible_company','TEXT');
  addColumn('responsible_cnpj','TEXT');
  // Carro elétrico incluído no simulador: quantidade de veículos e km/mês somados.
  // 0 ou vazio = não incluiu. Sinal forte de interesse; aparece no painel.
  addColumn('ev_count','INTEGER');
  addColumn('ev_km_month','INTEGER');
  db.exec('CREATE INDEX IF NOT EXISTS leads_created ON leads(created_at)');

  const fail=(message,status=400)=>Object.assign(new Error(message),{status});
  const userName=id=>id?db.prepare('SELECT name FROM users WHERE id=?').get(id)?.name||null:null;
  const toLead=row=>({
    id:row.id,protocol:row.protocol,name:row.name,email:row.email,phone:row.phone||'',city:row.city,state:row.state||'',
    region:row.region||'',company:row.company,responsibleCompany:row.responsible_company||'',responsibleCnpj:row.responsible_cnpj||'',electricVehicles:row.ev_count>0?{count:row.ev_count,kmPerMonth:row.ev_km_month||0}:null,service:row.service||'',notes:row.notes||'',source:row.source||'',status:row.status||'NEW',
    assignedTo:row.assigned_to||null,assignedName:userName(row.assigned_to),createdAt:row.created_at,updatedAt:row.updated_at||row.created_at
  });
  const canSee=(row,user)=>user.role==='admin'||!row.assigned_to||row.assigned_to===user.id;
  const findRow=(id,user)=>{
    const row=db.prepare('SELECT * FROM leads WHERE id=?').get(id);
    if(!row||!canSee(row,user))throw fail('Lead não encontrado.',404);
    return row;
  };

  function create(data,{ip='',responsibleCompany:rawResponsible='',responsibleCnpj:rawCnpj='',electricVehicleCount=0,electricVehicleKmPerMonth=0}={}){
    const name=String(data.name||'').trim(),email=String(data.email||'').trim().toLowerCase(),phone=String(data.phone||'').trim().slice(0,30),city=String(data.city||'').trim(),state=String(data.state||'').trim().toUpperCase(),company=String(data.company||'').trim().toLowerCase(),service=String(data.service||'').trim().slice(0,120),notes=String(data.notes||'').trim().slice(0,2000),source=String(data.source||'').trim().slice(0,120),region=String(data.region||'').trim().slice(0,60),responsibleCompany=String(rawResponsible||'').trim().slice(0,120),responsibleCnpj=String(rawCnpj||'').trim().slice(0,20);
    const evCount=Math.max(0,Math.min(9,Math.round(Number(electricVehicleCount)||0))),evKm=evCount?Math.max(0,Math.round(Number(electricVehicleKmPerMonth)||0)):0;
    if(!COMPANIES.includes(company))throw fail('Selecione uma empresa válida para o atendimento.');
    if(data.privacyAccepted!==undefined&&data.privacyAccepted!==true)throw fail('Confirme a finalidade do uso dos dados.');
    if(state&&state!=='OUTRO'&&!/^[A-Z]{2}$/.test(state))throw fail('Informe uma UF válida.');
    // O e-mail pode ficar vazio quando há WhatsApp/telefone com DDD (ex.: simulador público).
    const validEmail=/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)&&email.length<=254;
    const reachableByPhone=!email&&phone.replace(/\D/g,'').length>=10;
    if(name.length<2||name.length>120||!(validEmail||reachableByPhone)||!city||city.length>120)throw fail('Informe nome, e-mail (ou WhatsApp) e cidade válidos.');
    const id=crypto.randomUUID(),protocol=(company==='gotex'?'GT':'PS')+'-'+new Date().getFullYear()+'-'+crypto.randomBytes(3).toString('hex').toUpperCase(),now=Date.now();
    db.prepare("INSERT INTO leads(id,name,email,phone,city,state,region,responsible_company,responsible_cnpj,ev_count,ev_km_month,company,service,notes,source,protocol,created_at,ip,status,history,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'NEW','[]',?)").run(id,name,email,phone,city,state||null,region||null,responsibleCompany||null,responsibleCnpj||null,evCount||null,evCount?evKm:null,company,service||null,notes||null,source,protocol,now,ip,now);
    // O aviso corre depois da resposta e nunca rejeita: falha no email/WhatsApp não afeta o lead gravado.
    if(notifier)setImmediate(()=>notifier.notify({protocol,name,email,phone,city,state,region,service}));
    return {id,protocol};
  }

  function list(user,{status,company,q,electricVehicle,cleanup,page,pageSize}={}){
    const where=[],params=[];
    if(user.role!=='admin'){where.push('(assigned_to IS NULL OR assigned_to=?)');params.push(user.id);}
    if(status){
      if(status==='OPEN')where.push("status NOT IN ('WON','LOST')");
      else if(LEAD_STATUSES.includes(status)){where.push('status=?');params.push(status);}
    }
    if(company&&COMPANIES.includes(company)){where.push('company=?');params.push(company);}
    if(electricVehicle==='1')where.push('ev_count>0');
    // Atalhos de limpeza: só filtram; apagar continua a exigir seleção manual.
    if(cleanup==='test')where.push("name LIKE '%TESTE%'");
    if(cleanup==='old'){where.push('created_at<?');params.push(Date.now()-OLD_LEAD_DAYS*86400000);}
    if(q){const term='%'+String(q).trim().slice(0,120)+'%';where.push('(name LIKE ? OR email LIKE ? OR phone LIKE ? OR protocol LIKE ? OR city LIKE ? OR region LIKE ?)');params.push(term,term,term,term,term,term);}
    const clause=where.length?' WHERE '+where.join(' AND '):'';
    const size=Math.min(50,Math.max(1,Number(pageSize)||10)),current=Math.max(1,Number(page)||1);
    const total=db.prepare('SELECT COUNT(*) AS total FROM leads'+clause).get(...params).total;
    const rows=db.prepare('SELECT * FROM leads'+clause+' ORDER BY created_at DESC LIMIT ? OFFSET ?').all(...params,size,(current-1)*size);
    const visibility=user.role==='admin'?'':' AND (assigned_to IS NULL OR assigned_to=?)';
    const newCount=db.prepare("SELECT COUNT(*) AS total FROM leads WHERE status='NEW'"+visibility).get(...(user.role==='admin'?[]:[user.id])).total;
    return {items:rows.map(toLead),total,page:current,pageSize:size,newCount};
  }

  function get(id,user){
    const row=findRow(id,user),lead=toLead(row);
    lead.history=JSON.parse(row.history||'[]');
    return lead;
  }

  function update(id,user,data={}){
    const row=findRow(id,user),history=JSON.parse(row.history||'[]'),now=Date.now();
    let status=row.status||'NEW',assignedTo=row.assigned_to||null;
    const entry={date:new Date(now).toISOString(),actorId:user.id,actorName:user.name};
    if(data.status!==undefined){
      if(!LEAD_STATUSES.includes(data.status))throw fail('Situação inválida.');
      if(data.status!==status){entry.status={from:status,to:data.status};status=data.status;}
    }
    if(data.assignedTo!==undefined){
      const target=data.assignedTo||null;
      if(user.role!=='admin'&&target!==user.id)throw fail('Vendedores só podem assumir o lead para si.',403);
      if(user.role!=='admin'&&assignedTo&&assignedTo!==user.id)throw fail('Este lead já tem responsável.',409);
      if(target&&!db.prepare('SELECT id FROM users WHERE id=?').get(target))throw fail('Responsável não encontrado.');
      if(target!==assignedTo){entry.assignedTo={from:assignedTo,to:target,name:userName(target)};assignedTo=target;}
    }
    if(data.note!==undefined){
      const note=String(data.note||'').trim();
      if(note.length>2000)throw fail('A anotação deve ter até 2000 caracteres.');
      if(note)entry.note=note;
    }
    if(entry.status||entry.assignedTo||entry.note)history.push(entry);
    db.prepare('UPDATE leads SET status=?,assigned_to=?,history=?,updated_at=? WHERE id=?').run(status,assignedTo,JSON.stringify(history),now,id);
    return get(id,{role:'admin'});
  }

  // Só administradores. Tudo ou nada: se algum id não existe, não apaga nenhum.
  // Não há tabelas ligadas a leads (o histórico vive na coluna history), por isso não ficam órfãos.
  function remove(ids,user){
    if(user.role!=='admin')throw fail('Acesso exclusivo do administrador.',403);
    if(!Array.isArray(ids)||!ids.length||ids.length>100||ids.some(id=>typeof id!=='string'||!/^[A-Za-z0-9-]{1,64}$/.test(id)))throw fail('Selecione entre 1 e 100 leads.');
    const unique=[...new Set(ids)],find=db.prepare('SELECT id,protocol FROM leads WHERE id=?'),del=db.prepare('DELETE FROM leads WHERE id=?');
    db.exec('BEGIN IMMEDIATE');
    try{
      const rows=unique.map(id=>find.get(id));
      if(rows.some(row=>!row))throw fail('Lead não encontrado.',404);
      for(const row of rows)del.run(row.id);
      db.exec('COMMIT');
      const deleted=rows.map(row=>({id:row.id,protocol:row.protocol}));
      // Registo sem dados pessoais do lead: quem, quando, protocolo e id.
      console.info('[leads] apagados',JSON.stringify({by:user.id,at:new Date().toISOString(),leads:deleted}));
      return {deleted:deleted.length,items:deleted};
    }catch(error){if(db.isTransaction)db.exec('ROLLBACK');throw error;}
  }

  return {create,list,get,update,remove};
}

module.exports={createLeadService,LEAD_STATUSES};
