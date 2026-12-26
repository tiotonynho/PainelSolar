'use strict';

// Segurança HTTP para publicação atrás de proxy reverso (Caddy):
// - IP real e HTTPS lidos de X-Forwarded-For / X-Forwarded-Proto só quando a
//   conexão vem de um proxy confiável (TRUST_PROXY);
// - cabeçalhos de segurança (CSP, frame-ancestors, nosniff, Referrer-Policy, HSTS);
// - grupos de páginas públicas (PUBLIC_FEATURES), para expor só o necessário.

const net=require('node:net');

const normalizeIp=value=>{
  let ip=String(value||'').trim();
  if(ip.startsWith('[')&&ip.includes(']'))ip=ip.slice(1,ip.indexOf(']'));
  if(ip.startsWith('::ffff:')&&net.isIPv4(ip.slice(7)))ip=ip.slice(7);
  return ip;
};

// TRUST_PROXY: lista de IPs do proxy separados por vírgula (ex.: 127.0.0.1,::1).
// Vazio = nenhum proxy confiável: os cabeçalhos X-Forwarded-* são ignorados.
function parseTrustProxy(value){
  return new Set(String(value||'').split(',').map(normalizeIp).filter(Boolean));
}

function createProxyTrust(trustProxy=process.env.TRUST_PROXY){
  const trusted=trustProxy instanceof Set?trustProxy:parseTrustProxy(trustProxy);
  const fromTrustedProxy=req=>trusted.has(normalizeIp(req.socket?.remoteAddress));
  function clientIp(req){
    const remote=normalizeIp(req.socket?.remoteAddress)||'unknown';
    if(!fromTrustedProxy(req))return remote;
    const header=req.headers['x-forwarded-for'];
    if(!header)return remote;
    // Percorre da direita para a esquerda e para no primeiro endereço que não é
    // de um proxy confiável: os da esquerda podem ter sido forjados pelo cliente.
    const chain=String(header).split(',').map(normalizeIp).filter(Boolean);
    for(let index=chain.length-1;index>=0;index--){
      if(!trusted.has(chain[index]))return net.isIP(chain[index])?chain[index]:remote;
    }
    return chain[0]||remote;
  }
  function forwardedProto(req){
    if(!fromTrustedProxy(req))return null;
    const value=String(req.headers['x-forwarded-proto']||'').split(',')[0].trim().toLowerCase();
    return value||null;
  }
  // A conexão chegou por um proxy (mesmo que não confiável)? Usado para impedir
  // a configuração inicial "local" quando o servidor está atrás do Caddy.
  const viaProxy=req=>Boolean(req.headers['x-forwarded-for']||req.headers['x-forwarded-proto']||req.headers.forwarded||req.headers['x-real-ip']);
  return {clientIp,forwardedProto,fromTrustedProxy,viaProxy,trusted};
}

function isHttpsRequest(req,{publicUrl,proxy}){
  if(String(publicUrl||'').startsWith('https:'))return true;
  return proxy.forwardedProto(req)==='https';
}

const CONTENT_SECURITY_POLICY=[
  "default-src 'self'",
  "script-src 'self'",
  // 'unsafe-inline' em estilos: há atributos style em páginas existentes e
  // estilos aplicados por JS. Scripts continuam restritos ao próprio domínio.
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com data:",
  "img-src 'self' data: blob:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'"
].join('; ');

function applySecurityHeaders(res,{https=false}={}){
  res.setHeader('Content-Security-Policy',CONTENT_SECURITY_POLICY);
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('X-Frame-Options','DENY');
  res.setHeader('Permissions-Policy','camera=(), microphone=(), geolocation=(), payment=()');
  res.setHeader('Cross-Origin-Opener-Policy','same-origin');
  if(https)res.setHeader('Strict-Transport-Security','max-age=31536000');
}

// Grupos de páginas públicas. Sempre disponíveis: o simulador (/simular,
// /privacidade e a API do simulador), a tela de login do painel (/app, cujos
// dados exigem sessão) e o link do cliente (/cliente.html#TOKEN e
// /api/public/<token>: proposta, aceite e assinatura; cada link só abre a
// proposta do seu token). Os demais grupos são opcionais:
//   portal      — /, /portico-solar, /gotex e o formulário de leads
//   diagnostico — /portico/diagnostico, /gotex/diagnostico e suas APIs
// PUBLIC_FEATURES ausente ou vazio = todos (compatível com o uso local).
// Para expor só o simulador use explicitamente PUBLIC_FEATURES=simulador.
const OPTIONAL_FEATURES=Object.freeze(['portal','diagnostico']);
// Aceitos por compatibilidade com arquivos de configuração antigos; já são sempre públicos.
const ALWAYS_PUBLIC=Object.freeze(['simulador','cliente']);
function parsePublicFeatures(value){
  if(value===undefined||value===null||!String(value).trim())return new Set(OPTIONAL_FEATURES);
  const items=String(value).split(',').map(item=>item.trim().toLowerCase()).filter(Boolean);
  const unknown=items.filter(item=>!ALWAYS_PUBLIC.includes(item)&&!OPTIONAL_FEATURES.includes(item));
  if(unknown.length)throw new Error('PUBLIC_FEATURES inválido: '+unknown.join(', ')+'. Use simulador, portal, diagnostico.');
  return new Set(items.filter(item=>OPTIONAL_FEATURES.includes(item)));
}

const FEATURE_FILES=Object.freeze({
  portal:['landing.html','landing.js','portico-solar.html','gotex.html','brand.js'],
  diagnostico:['portico-diagnostico.html','portico-diagnostico.css','portico-diagnostico.js','gotex-diagnostico.html','gotex-diagnostico.css','gotex-diagnostico.js']
});

function fileAllowed(file,features){
  for(const [feature,files] of Object.entries(FEATURE_FILES)){
    if(files.includes(file))return features.has(feature);
  }
  return true;
}

module.exports={normalizeIp,parseTrustProxy,createProxyTrust,isHttpsRequest,applySecurityHeaders,CONTENT_SECURITY_POLICY,parsePublicFeatures,fileAllowed,OPTIONAL_FEATURES,FEATURE_FILES};
