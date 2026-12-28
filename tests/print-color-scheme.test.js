const test=require('node:test');const assert=require('node:assert');
const {readFileSync}=require('node:fs');const path=require('node:path');
// O modo escuro automático do Chrome Android escurecia os cartões da proposta impressa no celular.
test('páginas com proposta impressa recusam o modo escuro automático',()=>{
  for(const page of ['index.html','cliente.html'])
    assert.match(readFileSync(path.join(__dirname,'..',page),'utf8'),/<meta name="color-scheme" content="only light"/,page);
});
