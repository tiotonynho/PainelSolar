const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const Reviews=require('../reviews-service');
const {createServer}=require('../server');
const Simulator=require('../simulator-service');

const review=(autor,data,texto,estrelas=5)=>({autor,estrelas,data,texto});
const sample=()=>({
  atualizado_em:'2026-12-10',
  fonte:'Google (Perfil da Empresa)',
  pracas:{
    MG:{
      empresa:'Pórtico Solar Energy (Alfenas, MG)',nota_media:4.9,total:16,
      link_google:'https://maps.google.com/maps?cid=12757566606551077487',
      link_avaliar:'https://search.google.com/local/writereview?placeid=X',
      avaliacoes:[
        review('Ana B.','2021-05-19','Antiga'),
        review('Maria Aparecida Souza','2023-11-20','Mais recente <script>alert(1)</script>'),
        review('Sem texto','2024-01-01',''),
        review('Estrela errada','2024-01-01','x',6),
        review('Data errada','2023-02-30','x'),
        review('João Batista L.','2022-11-08','Terceira',4),
        review('Bia','2022-11-13','Segunda'),
        review('C D','2020-01-01','Velha 1'),
        review('E F','2019-01-01','Velha 2'),
        review('G H','2018-01-01','Velha 3'),
        review('I J','2017-01-01','Velha 4 (sai do limite)')
      ]
    },
    SC:{empresa:'Pórtico Solar Energy, unidade SC (GoTex IT)',nota_media:null,total:0,link_google:'https://maps.google.com/maps?cid=1',avaliacoes:[]}
  }
});

test('avaliações: normaliza, ordena das mais recentes, limita a 6 e abrevia nomes',()=>{
  const data=Reviews.normalizeReviewsFile(sample());
  const mg=data.regions.MG;
  assert.equal(mg.reviews.length,Reviews.MAX_REVIEWS);
  assert.deepEqual(mg.reviews.map(r=>r.date),['2023-11-20','2022-11-13','2022-11-08','2021-05-19','2020-01-01','2019-01-01']);
  assert.equal(mg.reviews[0].author,'Maria S.');
  assert.equal(mg.reviews[0].monthYear,'novembro de 2023');
  assert.equal(mg.reviews[0].text,'Mais recente <script>alert(1)</script>','o texto segue como texto; a página usa textContent');
  assert.equal(mg.reviews[1].author,'Bia');
  assert.equal(mg.reviews[2].author,'João L.');assert.equal(mg.reviews[2].stars,4);
  assert.equal(mg.rating,4.9);assert.equal(mg.total,16);
  assert.equal(mg.googleUrl,'https://maps.google.com/maps?cid=12757566606551077487');
  assert.equal(mg.label,'Avaliações da Pórtico Solar Energy em Alfenas (MG)');
  assert.equal(data.regions.SC.reviews.length,0);assert.equal(data.regions.SC.rating,null);
  assert.equal(data.updatedAt,'2026-12-10');
  assert.equal(Reviews.abbreviateName(''),'Cliente do Google');
  assert.equal(Reviews.abbreviateName('carlos d.'),'carlos D.');
});

test('avaliações: links só do Google com https; arquivo de exemplo ou sem avaliações é ignorado',()=>{
  assert.equal(Reviews.googleLink('https://maps.google.com/maps?cid=1'),'https://maps.google.com/maps?cid=1');
  assert.equal(Reviews.googleLink('https://www.google.com.br/maps/place/x'),'https://www.google.com.br/maps/place/x');
  for(const bad of ['http://maps.google.com/x','https://google.com.evil.example/x','javascript:alert(1)','https://evil.example/?google.com','https://user:pw@maps.google.com/']){
    assert.equal(Reviews.googleLink(bad),null,bad);
  }
  const evil=sample();evil.pracas.MG.link_google='javascript:alert(1)';
  assert.equal(Reviews.normalizeReviewsFile(evil).regions.MG.googleUrl,null);
  assert.equal(Reviews.normalizeReviewsFile({...sample(),exemplo:true}),null);
  assert.equal(Reviews.normalizeReviewsFile({pracas:{MG:{avaliacoes:[]},SC:{avaliacoes:[]}}}),null);
  for(const invalid of [null,[],'x',{},{pracas:[]}])assert.equal(Reviews.normalizeReviewsFile(invalid),null);
  // O modelo do repositório tem a estrutura válida, mas vem marcado como exemplo.
  const example=JSON.parse(fs.readFileSync(path.join(__dirname,'..','deploy','avaliacoes.example.json'),'utf8'));
  assert.equal(example.exemplo,true);
  assert.equal(Reviews.normalizeReviewsFile(example),null);
  const {exemplo,...structure}=example;
  assert.ok(Reviews.normalizeReviewsFile(structure).regions.MG.reviews.length>=3);
});

test('avaliações: SC sem avaliações e praça não escolhida mostram as de MG com rótulo',()=>{
  const data=Reviews.normalizeReviewsFile(sample());
  const sc=Reviews.pickRegion(data,'SC');
  assert.equal(sc.region,'MG');assert.equal(sc.foreign,true);
  assert.equal(sc.label,'Avaliações da Pórtico Solar Energy em Alfenas (MG)');
  assert.equal(Reviews.pickRegion(data,'').foreign,true);
  assert.equal(Reviews.pickRegion(data,'MG').foreign,false);
  const withSc=sample();withSc.pracas.SC.avaliacoes=[review('Lia M.','2026-10-01','Ótimo atendimento em Palhoça')];withSc.pracas.SC.nota_media=5;withSc.pracas.SC.total=1;
  const own=Reviews.pickRegion(Reviews.normalizeReviewsFile(withSc),'SC');
  assert.equal(own.region,'SC');assert.equal(own.foreign,false);
  const onlySc=sample();onlySc.pracas.MG.avaliacoes=[];onlySc.pracas.SC.avaliacoes=[review('Lia M.','2026-10-01','x')];
  assert.equal(Reviews.pickRegion(Reviews.normalizeReviewsFile(onlySc),'MG'),null,'MG não usa as de SC');
  assert.equal(Reviews.pickRegion(null,'SC'),null);
});

test('avaliações: serviço lê o arquivo, guarda em memória e relê quando muda',()=>{
  const dir=path.join(__dirname,'tmp','reviews-'+crypto.randomUUID());fs.mkdirSync(dir,{recursive:true});
  try{
    const file=path.join(dir,'avaliacoes.json'),warnings=[];
    const service=Reviews.createReviewsService({file,logger:{warn:message=>warnings.push(message)}});
    assert.equal(service.current(),null,'arquivo ausente');
    fs.writeFileSync(file,JSON.stringify(sample()));
    assert.equal(service.current().regions.MG.reviews[0].author,'Maria S.');
    let reads=0;const counting=Reviews.createReviewsService({file,fs:{...fs,statSync:fs.statSync,readFileSync:(...args)=>{reads++;return fs.readFileSync(...args);}}});
    counting.current();counting.current();counting.current();
    assert.equal(reads,1,'sem mudança no arquivo, não relê');
    const changed=sample();changed.pracas.MG.avaliacoes=[review('Nova Pessoa','2026-12-01','Instalação nova, muito bom!')];
    fs.writeFileSync(file,JSON.stringify(changed));
    fs.utimesSync(file,new Date(),new Date(Date.now()+5000));
    assert.equal(service.current().regions.MG.reviews[0].author,'Nova P.');
    fs.writeFileSync(file,'{ inválido');
    fs.utimesSync(file,new Date(),new Date(Date.now()+10000));
    assert.equal(service.current(),null);
    assert.match(warnings.at(-1),/JSON inválido/);
    fs.writeFileSync(file,'﻿'+JSON.stringify(sample()));
    fs.utimesSync(file,new Date(),new Date(Date.now()+15000));
    assert.ok(service.current(),'aceita UTF-8 com BOM (Bloco de Notas)');
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('rota pública de avaliações: praça SC cai nas de MG, arquivo ausente responde 404 e a página tem a seção',async t=>{
  const dir=path.join(__dirname,'tmp','reviews-route-'+crypto.randomUUID());fs.mkdirSync(dir,{recursive:true});
  const file=path.join(dir,'avaliacoes.json');fs.writeFileSync(file,JSON.stringify(sample()));
  const server=createServer({dataDir:dir,simulatorConfig:Simulator.loadSimulatorConfig({}),reviewsFile:file});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(async()=>{await new Promise(r=>server.close(r));fs.rmSync(dir,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+server.address().port;
  const sc=await fetch(base+'/api/public/simulador/avaliacoes?praca=SC');
  assert.equal(sc.status,200);
  assert.equal(sc.headers.get('cache-control'),'public, max-age=300');
  assert.match(sc.headers.get('content-security-policy'),/connect-src 'self'/);
  const body=await sc.json();
  assert.equal(body.region,'MG');assert.equal(body.foreign,true);
  assert.equal(body.label,'Avaliações da Pórtico Solar Energy em Alfenas (MG)');
  assert.equal(body.rating,4.9);assert.equal(body.total,16);assert.equal(body.reviews.length,6);
  assert.deepEqual(Object.keys(body.reviews[0]).sort(),['author','date','monthYear','stars','text']);
  assert.equal(JSON.stringify(body).includes('link_avaliar'),false);
  const mg=await fetch(base+'/api/public/simulador/avaliacoes?praca=mg').then(r=>r.json());
  assert.equal(mg.region,'MG');assert.equal(mg.foreign,false);
  const none=await fetch(base+'/api/public/simulador/avaliacoes').then(r=>r.json());
  assert.equal(none.foreign,true);
  assert.equal((await fetch(base+'/api/public/simulador/avaliacoes',{method:'POST'})).status,404);
  fs.rmSync(file);
  const missing=await fetch(base+'/api/public/simulador/avaliacoes?praca=SC');
  assert.equal(missing.status,404);
  const page=await fetch(base+'/simular').then(r=>r.text());
  assert.match(page,/id="simReviews"/);assert.match(page,/O que nossos clientes dizem no Google/);
  // O texto dos clientes nunca passa por innerHTML na página.
  const script=fs.readFileSync(path.join(__dirname,'..','simulador.js'),'utf8');
  assert.doesNotMatch(script,/innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  assert.doesNotMatch(script,/google\.com|googleapis/,'o navegador não chama o Google');
});
