const test=require('node:test');const assert=require('node:assert');
const {readFileSync,readdirSync}=require('node:fs');const path=require('node:path');
const root=path.join(__dirname,'..');
// <datalist> sozinho não abre lista no Chrome Android/Safari iOS: cada campo com list= precisa de um <select> nativo ao lado.
test('campos com datalist têm select nativo com opção de marca livre',()=>{
  const pages=readdirSync(root).filter(file=>file.endsWith('.html'));
  let checked=0;
  for(const page of pages){
    const html=readFileSync(path.join(root,page),'utf8');
    for(const [,name] of html.matchAll(/<input name="(\w+)" list="\w+"/g)){
      const select=html.match(new RegExp(`<select data-fills="${name}"[^>]*>(.*?)</select>`));
      assert.ok(select,`${page}: ${name} sem select nativo`);
      assert.match(select[1],/<option value="__outra">/,`${page}: ${name} sem opção para digitar outra marca`);
      checked++;
    }
  }
  assert.equal(checked,2,'esperados moduleBrand e inverterBrand');
});
test('proposta reaberta sincroniza o select com a marca salva',()=>{
  const app=readFileSync(path.join(root,'app.js'),'utf8');
  const restore=app.slice(app.indexOf('function restoreQuoteForm'),app.indexOf('function calculate'));
  assert.match(restore,/select\[data-fills\]'\)\.forEach\(syncBrandPicker\)/);
});
