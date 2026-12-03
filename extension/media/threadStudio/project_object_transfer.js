'use strict';

// Large indices repeat the same URI, source path and property names in every
// occurrence. Intern strings and row shapes for the webview message only.
// Unpacking restores the regular object model used by navigation and diagrams.
const ZephyrObjectTransfer=(()=>{
  function pack_model(model) {
    if (model.type!=='projectFlow' || model.status!=='ready' || !model.trackedObjects) return model;
    const {trackedObjects,...rest}=model;
    if (trackedObjects.length<128 && trackedObjects.reduce((sum,o)=>sum+o.uses.length,0)<1024) return model;
    const words=[],wordIds=new Map(),shapes=[],shapeIds=new Map();
    function intern(value,identity=false) {
      if (!wordIds.has(value)) {
        let stored=value;
        // Source identities encode a URI and declaration token, and member
        // identities contain their root identity. Keep these bytes once too.
        if (identity && value.startsWith('["')) {
          try {
            const parts=JSON.parse(value);
            if (JSON.stringify(parts)===value && parts.length>=2 && typeof parts[0]==='string') {
              if (parts.length===4 && typeof parts[1]==='string' && parts.slice(2).every(v=>Number.isInteger(v) && v>=0))
                stored=[intern(parts[0]),intern(parts[1]),parts[2],parts[3]];
              else if (parts.every(v=>typeof v==='string')) stored=[...parts.map((v,i)=>intern(v,i===0)),-1];
            }
          } catch { /* Opaque keys remain ordinary strings. */ }
        }
        wordIds.set(value,words.length);words.push(stored);
      }
      return wordIds.get(value);
    }
    function row(object) {
      const shape=[],values=[];
      for (const [key,value] of Object.entries(object)) {
        if (value===undefined) continue;
        if (key==='uses') {shape.push('r'+key);values.push(value.map(row));}
        else if (typeof value==='string') {shape.push('s'+key);values.push(intern(value,key==='key' || key==='rootKey'));}
        else {shape.push('v'+key);values.push(value);}
      }
      const name=shape.join('|');
      if (!shapeIds.has(name)) {shapeIds.set(name,shapes.length);shapes.push(shape);}
      return [shapeIds.get(name),...values];
    }
    const rows=trackedObjects.map(row);
    return {...rest,objectTable:{version:1,shapes,words,rows}};
  }

  function unpack_model(message) {
    if (!message.objectTable) return message;
    const {objectTable,...rest}=message;
    if (objectTable.version!==1) return {...rest,status:'error',trackedObjects:[]};
    const {shapes,rows}=objectTable,words=[];
    for (const word of objectTable.words) {
      if (typeof word==='string') words.push(word);
      else if (word.at(-1)===-1) words.push(JSON.stringify(word.slice(0,-1).map(id=>words[id])));
      else words.push(JSON.stringify([words[word[0]],words[word[1]],word[2],word[3]]));
    }
    function decode(row) {
      const result={},shape=shapes[row[0]];
      for (const [i,field] of shape.entries()) {
        const value=row[i+1];
        result[field.slice(1)]=field[0]==='r'?value.map(decode):field[0]==='s'?words[value]:value;
      }
      return result;
    }
    return {...rest,trackedObjects:rows.map(decode)};
  }
  return {pack_model,unpack_model};
})();

if (typeof module!=='undefined') module.exports=ZephyrObjectTransfer;
