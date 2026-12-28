const test=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');const path=require('node:path');
const {proposalFooter}=require('../pricing-config');
const read=file=>fs.readFileSync(path.join(__dirname,'..',file),'utf8');

test('rodapé da proposta de MG: Pórtico em Alfenas, email da Pórtico, telefone de MG',()=>{
  assert.deepEqual(proposalFooter('MG'),{company:'Pórtico Solar Energy - Alfenas-MG',contact:'porticosolar@gmail.com • (35) 98409-2508'});
});

test('rodapé da proposta de SC: GoTex em Biguaçu, email GoTex, telefone de SC',()=>{
  assert.deepEqual(proposalFooter('SC'),{company:'GoTex Tecnologia e Infraestrutura - Biguaçu-SC',contact:'gotextecnologia@gmail.com • (48) 99160-1152'});
  assert.deepEqual(proposalFooter(' sc '),proposalFooter('SC'));
});

test('sem região ou região fora das praças: usa MG',()=>{
  for(const state of [undefined,null,'','SP'])assert.deepEqual(proposalFooter(state),proposalFooter('MG'));
});

test('painel e link do cliente preenchem o rodapé pela UF da proposta e o email antigo sumiu',()=>{
  for(const [html,js,prefix] of [['index.html','app.js','p'],['cliente.html','cliente.js','c']]){
    const page=read(html),script=read(js);
    assert.match(page,new RegExp(`id="${prefix}FooterCompany"`));assert.match(page,new RegExp(`id="${prefix}FooterContact"`));
    assert.ok(page.indexOf('pricing-config.js')>=0&&page.indexOf('pricing-config.js')<page.indexOf(js),html+' carrega pricing-config.js antes de '+js);
    assert.match(script,/PricingConfig\.proposalFooter\((r|p)\.state\)/);
    assert.doesNotMatch(page+script,/antoniocruz@porticosolar/);
  }
});
