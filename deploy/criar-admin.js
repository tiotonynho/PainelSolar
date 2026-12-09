#!/usr/bin/env node
'use strict';

// Cria a conta administradora direto no banco, no próprio servidor.
// Em produção (PUBLIC_URL definido ou atrás do Caddy) a tela de configuração
// inicial pelo navegador fica bloqueada de propósito; use este comando.
//
// Uso (no servidor, como usuário solarpro):
//   node deploy/criar-admin.js --nome "Seu Nome" --email voce@empresa.com.br
//   node deploy/criar-admin.js --nome "Segundo Admin" --email outro@empresa.com.br --adicional
// A senha é pedida no terminal (não aparece na tela) e não fica no histórico.

const path=require('node:path');
const crypto=require('node:crypto');
const readline=require('node:readline');
const {openDatabase}=require('../db');
const {createAuth,passwordHash}=require('../auth');

async function createAdmin(dataDir,{name,email,password,additional=false}){
  name=String(name||'').trim();email=String(email||'').trim().toLowerCase();
  if(!name||name.length>120)throw new Error('Informe o nome (--nome).');
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||email.length>254)throw new Error('Informe um e-mail válido (--email).');
  const db=openDatabase(dataDir);
  try{
    createAuth(db,{publicUrl:'',body:async()=>({})});
    const count=db.prepare('SELECT count(*) AS n FROM users').get().n;
    if(count>0&&!additional)throw new Error('Já existe conta cadastrada. Para criar outro administrador use --adicional, ou cadastre pelo menu Equipe.');
    if(db.prepare('SELECT id FROM users WHERE email=?').get(email))throw new Error('Já existe uma conta com esse e-mail.');
    const encoded=await passwordHash(password);
    const id=crypto.randomUUID();
    db.exec('BEGIN IMMEDIATE');
    try{
      db.prepare('INSERT INTO users(id,name,email,password_hash,role) VALUES (?,?,?,?,?)').run(id,name,email,encoded,'admin');
      const hasRecords=db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='records'").get();
      if(count===0&&hasRecords&&db.prepare('PRAGMA table_info(records)').all().some(column=>column.name==='owner_id'))db.prepare('UPDATE records SET owner_id=? WHERE owner_id IS NULL').run(id);
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}
    return {id,name,email};
  }finally{db.close();}
}

function askHidden(question){
  return new Promise(resolve=>{
    const rl=readline.createInterface({input:process.stdin,output:process.stdout,terminal:true});
    rl._writeToOutput=text=>{if(text.includes(question))process.stdout.write(question);};
    rl.question(question,answer=>{rl.close();process.stdout.write('\n');resolve(answer);});
  });
}

function parseArgs(argv){
  const args={additional:false};
  for(let index=0;index<argv.length;index++){
    if(argv[index]==='--nome')args.name=argv[++index];
    else if(argv[index]==='--email')args.email=argv[++index];
    else if(argv[index]==='--adicional')args.additional=true;
    else throw new Error('Opção desconhecida: '+argv[index]);
  }
  return args;
}

async function main(){
  const args=parseArgs(process.argv.slice(2));
  if(!process.stdin.isTTY)throw new Error('Rode este comando num terminal interativo (SSH ou Terminal do navegador da Hostinger) para digitar a senha.');
  const dataDir=process.env.SOLARPRO_DATA_DIR||path.join(__dirname,'..','.data');
  const password=await askHidden('Senha (mínimo 10 caracteres): ');
  const confirmation=await askHidden('Repita a senha: ');
  if(password!==confirmation)throw new Error('As senhas não conferem.');
  const user=await createAdmin(dataDir,{...args,password});
  console.log(`Administrador criado: ${user.name} <${user.email}>. Banco: ${dataDir}`);
}

if(require.main===module)main().catch(error=>{console.error('Erro: '+error.message);process.exit(1);});
module.exports={createAdmin,parseArgs};
