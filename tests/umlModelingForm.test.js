'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {execFile}=require('node:child_process');
const fs=require('node:fs/promises'), path=require('node:path'), os=require('node:os');
const {pathToFileURL}=require('node:url'), {promisify}=require('node:util');
const {modeling_html}=require('../extension/umlModelingView');
const {uml_templates}=require('../extension/umlTemplates');

function exercise(context) {
  const id=name=>document.getElementById(name);
  const check=(ok,reason)=>{if (!ok) throw Error(reason);};
  const deliver=data=>window.dispatchEvent(new MessageEvent('message',{data}));
  const input=(selector,value)=>{id(selector).value=value;id(selector).dispatchEvent(new Event('input',{bubbles:true}));};
  const select=template=>document.querySelector('label[for="uml-template-'+template+'"]').click();
  const last=()=>window.messages.at(-1);
  try {
    check(last().action==='ready','ready handshake');
    for (const action of ['open-model','browse-folder','create-model','source-activity','source-communication']) {
      check(id(action).disabled,'action disabled before context: '+action);
      id(action).click();
    }
    check(window.messages.length===1,'only ready is sent before context');
    deliver(context);
    for (const action of ['open-model','browse-folder','create-model'])
      check(!id(action).disabled,'action available after context: '+action);
    check(document.querySelectorAll('.choice:not([hidden])').length===15,'fourteen templates and the canvas are visible');
    check(id('uml-name').value==='saved.puml' && id('uml-folder').value==='saved diagrams','restore saved fields');
    for (const kind of ['activity','communication']) {
      id('source-'+kind).click();
      check(last().action==='analyzeSource' && last().kind===kind,'open selected source UML from the form');
      deliver({type:'result',ok:true,message:''});
      check(id('uml-name').value==='saved.puml' && id('uml-folder').value==='saved diagrams','preserve manual design draft');
    }
    check(document.querySelector('.choice:not([hidden]) svg use').getBoundingClientRect().width>0,'notation icons visible');
    check(document.documentElement.scrollWidth<=innerWidth,'no horizontal page overflow');
    input('uml-search','timing');
    check(document.querySelectorAll('.choice:not([hidden])').length===1,'bilingual inline search');
    check(id('create-model').disabled,'filtered out selection cannot submit');
    const clear=id('clear-search');
    check(clear.getBoundingClientRect().width>0 && id('uml-empty').hidden,'clear is reachable for a partial match hiding the current template');
    clear.click();
    check(document.activeElement===id('uml-search') && !id('create-model').disabled && id('uml-name').value==='saved.puml' &&
      id('uml-folder').value==='saved diagrams' && clear.hidden,'clearing restores the selected diagram and retains the draft');
    input('uml-search','timing');
    select('timing');id('create-model').click();
    check(last().template==='timing' && last().name==='saved.puml','create matching type with custom name');
    deliver({type:'result',ok:true,message:''});
    input('uml-search','__no_match__');
    check(!id('uml-empty').hidden && id('create-model').disabled,'empty search offers recovery and cannot create');
    id('clear-search').click();
    select('sequence');check(id('uml-name').value==='saved.puml','keep custom name on selection');
    input('uml-name','sequence.puml');select('class');
    check(id('uml-name').value==='class.puml','suggest new template filename');
    input('uml-folder','docs/diagrams');id('browse-folder').click();
    check(last().action==='browseFolder' && last().folder==='docs/diagrams','native folder browser');
    deliver({type:'result',ok:true,message:''});
    check(id('uml-folder').value==='docs/diagrams','cancel preserves folder');
    id('browse-folder').click();deliver({type:'folder',value:'chosen diagrams'});
    id('uml-preview').click();id('create-model').click();
    check(last().action==='create' && last().template==='class' && last().folder==='chosen diagrams' && last().preview,'create with selected options');
    deliver({type:'result',ok:false,message:'Already exists'});
    check(id('uml-status').textContent==='Already exists' && !id('create-model').disabled,'visible recoverable error');
    const collision={type:'result',ok:false,message:'Already exists',conflict:{suggestion:'class-3.puml',canOpen:true}};
    const retry=id('use-suggestion'),open=id('open-conflict'),notice=id('uml-conflict');
    id('create-model').click();deliver(collision);
    check(!notice.hidden && document.activeElement===retry && retry.innerText.includes('class-3.puml'),'keyboard focus on suggested filename');
    check(id('uml-name').value==='class.puml' && id('uml-name').getAttribute('aria-invalid')==='true','preserve original draft');
    const count=window.messages.length;
    retry.click();
    check(window.messages.length===count && notice.hidden && id('uml-name').value==='class-3.puml','choose without creating');
    check(id('uml-preview').checked && id('uml-folder').value==='chosen diagrams' && !id('uml-status').textContent,'keep destination and preview');
    id('create-model').click();
    check(last().name==='class-3.puml' && last().preview,'confirm separately');
    input('uml-name','later.puml');deliver(collision);
    check(notice.hidden && !id('uml-status').textContent && id('uml-name').value==='later.puml','ignore late reports after typing');
    id('create-model').click();
    deliver({...collision,conflict:{canOpen:true}});
    check(!open.hidden && retry.hidden,'opening survives missing directory access');
    open.click();
    check(last().action==='openConflict' && notice.hidden,'open only the existing file');
    deliver({type:'result',ok:true,message:'Opened'});
    id('create-model').click();deliver(collision);
    input('uml-folder','different');
    open.click();retry.click();
    check(notice.hidden && last().action==='create' && id('uml-name').value==='later.puml','editing hides and cancels stale actions');
    id('browse-folder').click();input('uml-folder','chosen diagrams');deliver({type:'folder',value:'old'});
    check(id('uml-folder').value==='chosen diagrams','a late folder reply never reverts typed changes');
    id('create-model').click();
    deliver({...collision,conflict:{suggestion:'a'.repeat(120)+'.puml',canOpen:false}});
    check(!retry.hidden && open.hidden && document.documentElement.scrollWidth<=innerWidth,'long names wrap without a misplaced open button');
    deliver(context);
    check(id('uml-folder').value==='chosen diagrams','keep draft on repeated context');
    input('uml-name','firmware.puml');select('umlet');
    check(id('uml-name').value==='firmware.uxf' && id('preview-option').hidden,'canvas picks its format');
    id('create-model').click();check(last().template==='umlet' && !last().preview,'canvas editor');
    deliver({type:'result',ok:true,message:''});
    id('open-model').click();check(last().action==='open' && last().folder==='chosen diagrams','open existing diagram');
    parent.postMessage('pass','*');
  } catch (error) {parent.postMessage(error.message,'*');}
}

function page(language) {
  const root=path.resolve(__dirname,'../extension');
  const t=(zh,en)=>language==='zh' ? zh : en;
  const webview={cspSource:'file:',asWebviewUri:file=>pathToFileURL(file).href};
  const html=modeling_html(webview,{Uri:{joinPath:path.join}},root,t);
  const nonce=html.match(/script nonce="([^"]+)"/)[1];
  const templates=uml_templates.map(item=>({...item,title:t(item.zh,item.en),alias:t(item.en,item.zh),
    description:t(item.descriptionZh,item.descriptionEn)}));
  const context={type:'context',folder:'/app',templates,language};
  const setup=`<script nonce="${nonce}">let draft={root:'/app',name:'saved.puml',folder:'saved diagrams'};
    window.messages=[];window.acquireVsCodeApi=()=>({getState:()=>draft,setState:s=>draft=s,postMessage:m=>messages.push(m)});</script>`;
  const probe=`<script nonce="${nonce}">(${exercise.toString()})(${JSON.stringify(context)});</script>`;
  return html.replace('<script nonce=',setup+'<script nonce=').replace('</body>',probe+'</body>');
}

const chrome=process.env.ZEPHYR_TEST_CHROME;
test('UML modeling form selects, creates and opens diagrams at narrow and full widths',
  {skip:!chrome && 'Set ZEPHYR_TEST_CHROME to a Chromium executable'},async t=>{
    const dir=await fs.mkdtemp(path.join(os.tmpdir(),'zephyr-uml-form-'));
    t.after(()=>fs.rm(dir,{recursive:true,force:true,maxRetries:4,retryDelay:100}));
    for (const language of ['zh','en']) await fs.writeFile(path.join(dir,language+'.html'),page(language));
    const runner=path.join(dir,'index.html');
    const frames=[['zh',380],['en',1380]].map(([lang,width])=>'<iframe width="'+width+'" height="650" src="'+lang+'.html"></iframe>');
    await fs.writeFile(runner,'<!doctype html><body><script>const results=[];onmessage=e=>{results.push(e.data);document.body.dataset.results=results.join(";");};</script>'+frames.join('')+'</body>');
    const {stdout}=await promisify(execFile)(chrome,['--headless','--disable-gpu','--no-first-run','--disable-extensions',
      '--user-data-dir='+path.join(dir,'profile'),'--virtual-time-budget=3000','--dump-dom',pathToFileURL(runner).href],
      {windowsHide:true,timeout:30000,maxBuffer:1024*1024});
    assert.equal(stdout.match(/data-results="([^"]+)"/)?.[1],'pass;pass');
  });
