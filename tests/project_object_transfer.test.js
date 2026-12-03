'use strict';

const test=require('node:test'),assert=require('node:assert/strict');
const {pack_model,unpack_model}=require('../extension/media/threadStudio/project_object_transfer');
const json=value=>JSON.parse(JSON.stringify(value));

test('large webview object tables preserve exact identifiers, alias spellings, binding scopes and occurrence handles',()=>{
  const uri='file:///C:/Zephyr%20app/主目录/watch.c';
  const items=Array.from({length:160},(_,index)=>{
    const name='state'+index,rootKey=JSON.stringify([uri,name,20,index]),key=JSON.stringify([rootKey,'flags']);
    return {key,rootKey,uri,name:name+'.flags',memberPath:['flags'],file_local:false,scope:{startLine:20,endLine:50},
      type:undefined,uses:[{uri,line:20,column:index,owner:0,role:'definition',spelling:name},
        {uri,line:40,column:index+8,endColumn:index+13,owner:0,role:'readwrite',viaPointer:'p',expression:'p->flags',spelling:'flags'}]};
  });
  items[1].key='["opaque but not JSON';items[3].key='["two","parts"]';
  const model={type:'projectFlow',status:'ready',trackedObjects:items,functions:[],revision:1};
  const wire=pack_model(model);assert.equal(wire.trackedObjects,undefined);assert.equal(model.trackedObjects,items);
  assert.deepEqual(unpack_model(json(wire)),json(model));
  assert.ok(JSON.stringify(wire).length<JSON.stringify(model).length/2);
  assert.equal(unpack_model({...wire,objectTable:{version:42}}).status,'error');
  const small={...model,trackedObjects:items.slice(0,1)};
  assert.equal(pack_model(small),small);assert.equal(unpack_model(small),small);
});
