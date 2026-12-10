'use strict';

// Avaliações de clientes do Google exibidas no simulador público (/simular).
// Os textos ficam num arquivo JSON fora do repositório (SIMULADOR_AVALIACOES_ARQUIVO,
// padrão /var/lib/solarpro/avaliacoes.json), atualizado à mão a partir do Perfil da
// Empresa no Google. Nada aqui consulta o Google: o servidor só lê o arquivo, guarda
// em memória e relê quando ele muda (data de modificação ou tamanho). Arquivo ausente
// ou inválido = sem avaliações, e a seção não aparece na página.
// Modelo da estrutura: deploy/avaliacoes.example.json.

const nodeFs=require('node:fs');

const DEFAULT_FILE='/var/lib/solarpro/avaliacoes.json';
const REGIONS=Object.freeze(['MG','SC']);
const MAX_REVIEWS=6;
const MAX_FILE_BYTES=256*1024;
const MAX_TEXT=700;
// Rótulo mostrado quando as avaliações exibidas não são da praça escolhida
// (ex.: cidade de SC sem avaliações próprias mostra as de MG). Substituível por "rotulo".
const DEFAULT_LABELS=Object.freeze({
  MG:'Avaliações da Pórtico Solar Energy em Alfenas (MG)',
  SC:'Avaliações da Pórtico Solar Energy, unidade SC'
});
const MONTHS=['janeiro','fevereiro','março','abril','maio','junho','julho','agosto','setembro','outubro','novembro','dezembro'];

const cleanText=(value,max)=>{
  if(typeof value!=='string')return '';
  // Remove caracteres de controle (mantém quebras de linha) e espaços sobrando.
  const text=value.replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g,' ').replace(/[ \t]+/g,' ').replace(/\n{3,}/g,'\n\n').trim();
  return text.length>max?text.slice(0,max-1).trimEnd()+'…':text;
};

// "Maria Aparecida Souza" -> "Maria S."; "Carlos D." fica igual. Só o primeiro nome
// aparece por inteiro, para não expor o nome completo do cliente.
function abbreviateName(value){
  const words=cleanText(value,80).replace(/\.+/g,' ').split(/\s+/).filter(Boolean);
  if(!words.length)return 'Cliente do Google';
  if(words.length===1)return words[0];
  return words[0]+' '+words[words.length-1].charAt(0).toLocaleUpperCase('pt-BR')+'.';
}

function parseDate(value){
  const match=/^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value||''));
  if(!match)return null;
  const [year,month,day]=match.slice(1).map(Number);
  const date=new Date(Date.UTC(year,month-1,day));
  if(date.getUTCFullYear()!==year||date.getUTCMonth()!==month-1||date.getUTCDate()!==day)return null;
  return {iso:match[0],monthYear:MONTHS[month-1]+' de '+year};
}

// Só links https do Google: o arquivo não consegue levar o visitante para outro site.
function googleLink(value){
  try{
    const url=new URL(String(value||''));
    const host=url.hostname.toLowerCase();
    const allowed=host==='google.com'||host.endsWith('.google.com')||host==='google.com.br'||host.endsWith('.google.com.br')||host==='g.page'||host==='maps.app.goo.gl';
    return url.protocol==='https:'&&allowed&&!url.username&&!url.password?url.href:null;
  }catch{return null;}
}

function normalizeReview(raw){
  if(!raw||typeof raw!=='object')return null;
  const stars=Number(raw.estrelas);
  const date=parseDate(raw.data);
  const text=cleanText(raw.texto,MAX_TEXT);
  if(!Number.isInteger(stars)||stars<1||stars>5||!date||!text)return null;
  return {author:abbreviateName(raw.autor),stars,date:date.iso,monthYear:date.monthYear,text};
}

function normalizeRegion(id,raw){
  if(!raw||typeof raw!=='object'||Array.isArray(raw))return null;
  const reviews=(Array.isArray(raw.avaliacoes)?raw.avaliacoes:[]).map(normalizeReview).filter(Boolean)
    .sort((a,b)=>b.date.localeCompare(a.date)).slice(0,MAX_REVIEWS);
  const rating=Number(raw.nota_media);
  const total=Number(raw.total);
  return {
    region:id,
    company:cleanText(raw.empresa,120),
    label:cleanText(raw.rotulo,140)||DEFAULT_LABELS[id],
    rating:raw.nota_media!==null&&raw.nota_media!==undefined&&Number.isFinite(rating)&&rating>=1&&rating<=5?Math.round(rating*10)/10:null,
    total:Math.max(Number.isInteger(total)&&total>=0?total:0,reviews.length),
    googleUrl:googleLink(raw.link_google),
    reviews
  };
}

// Valida e reduz o arquivo ao que a página precisa. Devolve null se não houver
// nenhuma praça com avaliação para mostrar.
function normalizeReviewsFile(data){
  if(!data||typeof data!=='object'||Array.isArray(data))return null;
  // O modelo do repositório vem marcado com "exemplo": true e nunca é exibido.
  if(data.exemplo===true)return null;
  const source=data.pracas;
  if(!source||typeof source!=='object'||Array.isArray(source))return null;
  const regions={};
  for(const id of REGIONS){
    const region=normalizeRegion(id,source[id]);
    if(region)regions[id]=region;
  }
  if(!Object.values(regions).some(region=>region.reviews.length))return null;
  const updated=parseDate(data.atualizado_em);
  return {updatedAt:updated?updated.iso:null,source:cleanText(data.fonte,80)||'Google',regions};
}

// Qual praça mostrar: a escolhida, se tiver avaliações; senão MG (com rótulo).
function pickRegion(data,regionId){
  if(!data)return null;
  const own=data.regions[regionId];
  if(own&&own.reviews.length)return {...own,foreign:false};
  const fallback=data.regions.MG;
  return fallback&&fallback.reviews.length?{...fallback,foreign:true}:null;
}

function createReviewsService({file=process.env.SIMULADOR_AVALIACOES_ARQUIVO||DEFAULT_FILE,fs=nodeFs,logger=console}={}){
  let cache={key:null,data:null};
  let lastError=null;
  function current(){
    let stat;
    try{stat=fs.statSync(file);}catch{cache={key:'missing',data:null};return null;}
    const key=stat.mtimeMs+':'+stat.size;
    if(cache.key===key)return cache.data;
    let data=null,error=null;
    try{
      if(!stat.isFile())error='não é um arquivo';
      else if(stat.size>MAX_FILE_BYTES)error='maior que '+MAX_FILE_BYTES/1024+' KB';
      else{
        data=normalizeReviewsFile(JSON.parse(fs.readFileSync(file,'utf8').replace(/^﻿/,'')));
        if(!data)error='sem avaliações válidas (ou marcado como exemplo)';
      }
    }catch(caught){error=caught instanceof SyntaxError?'JSON inválido: '+caught.message:'não foi possível ler';}
    if(error&&error!==lastError)logger?.warn?.('Avaliações do simulador ('+file+'): '+error+'. A seção fica oculta.');
    lastError=error;
    cache={key,data};
    return data;
  }
  return {current,file};
}

module.exports={createReviewsService,normalizeReviewsFile,pickRegion,abbreviateName,googleLink,DEFAULT_FILE,DEFAULT_LABELS,MAX_REVIEWS};
