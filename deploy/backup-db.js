#!/usr/bin/env node
'use strict';

// Cópia de segurança do banco SQLite com a API de backup do SQLite (node:sqlite),
// segura com o servidor em funcionamento: não copia o arquivo em uso.
// Mantém as cópias dos últimos N dias (padrão 14) e apaga as mais antigas.
//
// Variáveis: SOLARPRO_DATA_DIR (pasta do banco), SOLARPRO_BACKUP_DIR (destino),
// SOLARPRO_BACKUP_DIAS (dias guardados, padrão 14).

const fs=require('node:fs');
const path=require('node:path');
const {DatabaseSync,backup}=require('node:sqlite');

const PREFIX='contracts-';
const SUFFIX='.sqlite';

function stamp(date){
  return date.toISOString().replace(/[-:]/g,'').replace(/\..+$/,'').replace('T','-');
}

async function runBackup({dataDir,backupDir,keepDays=14,now=new Date()}){
  const source=path.join(dataDir,'contracts.sqlite');
  if(!fs.existsSync(source))throw new Error('Banco não encontrado: '+source);
  fs.mkdirSync(backupDir,{recursive:true,mode:0o700});
  const target=path.join(backupDir,PREFIX+stamp(now)+SUFFIX);
  const db=new DatabaseSync(source,{readOnly:true});
  try{await backup(db,target);}finally{db.close();}
  fs.chmodSync(target,0o600);
  // Confere a cópia antes de apagar as antigas.
  const check=new DatabaseSync(target,{readOnly:true});
  try{
    const result=check.prepare('PRAGMA integrity_check').get();
    if(Object.values(result)[0]!=='ok')throw new Error('Cópia corrompida: '+target);
  }finally{check.close();}
  const limit=now.getTime()-keepDays*86400000,removed=[];
  for(const file of fs.readdirSync(backupDir)){
    if(!file.startsWith(PREFIX)||!file.endsWith(SUFFIX))continue;
    const full=path.join(backupDir,file);
    if(full!==target&&fs.statSync(full).mtimeMs<limit){fs.rmSync(full);removed.push(file);}
  }
  return {target,removed};
}

if(require.main===module){
  const dataDir=process.env.SOLARPRO_DATA_DIR||path.join(__dirname,'..','.data');
  const backupDir=process.env.SOLARPRO_BACKUP_DIR||path.join(dataDir,'..','backups');
  const keepDays=Number(process.env.SOLARPRO_BACKUP_DIAS||14);
  runBackup({dataDir,backupDir,keepDays}).then(({target,removed})=>{
    console.log('Backup criado: '+target+(removed.length?' · removidos: '+removed.join(', '):''));
  }).catch(error=>{console.error('Erro no backup: '+error.message);process.exit(1);});
}

module.exports={runBackup};
