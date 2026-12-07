#!/usr/bin/env node
'use strict';

// Gera um pacote .zip do projeto para enviar ao servidor (forma "b" do guia).
// Usa `git archive`, que inclui só arquivos versionados: .env, .data/, dist/,
// node_modules/ e outros itens do .gitignore nunca entram. Antes de gerar,
// confere a lista e recusa qualquer caminho proibido.
//
// Uso, na pasta do projeto:  node deploy/gerar-pacote.js
// Resultado: dist/solarpro-<commit>.zip

const {execFileSync}=require('node:child_process');
const fs=require('node:fs');
const path=require('node:path');

const FORBIDDEN=[/^\.env$/,/^\.env\.(?!example$)/,/(^|\/)\.env$/,/^\.data\//,/(^|\/)node_modules\//,/^dist\//,/^tests\/tmp\//,/\.sqlite(-wal|-shm)?$/i];

function forbiddenEntries(files){
  return files.filter(file=>FORBIDDEN.some(pattern=>pattern.test(file)));
}

function main(){
  const root=path.join(__dirname,'..');
  const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim();
  const commit=git('rev-parse','--short','HEAD');
  const pending=git('status','--porcelain','--untracked-files=no');
  if(pending)console.warn('Atenção: há alterações não commitadas. O pacote contém apenas o último commit ('+commit+').');
  const files=git('ls-tree','-r','--name-only','HEAD').split('\n').filter(Boolean);
  const blocked=forbiddenEntries(files);
  if(blocked.length)throw new Error('Arquivos que não podem ir para o servidor estão versionados: '+blocked.join(', '));
  fs.mkdirSync(path.join(root,'dist'),{recursive:true});
  const output=path.join(root,'dist','solarpro-'+commit+'.zip');
  git('archive','--format=zip','-o',output,'HEAD');
  console.log('Pacote gerado: '+output+' ('+files.length+' arquivos, commit '+commit+')');
  console.log('Envie ao servidor, por exemplo:  scp "'+output+'" root@IP_DO_SERVIDOR:/root/');
}

if(require.main===module){
  try{main();}catch(error){console.error('Erro: '+error.message);process.exit(1);}
}
module.exports={forbiddenEntries};
