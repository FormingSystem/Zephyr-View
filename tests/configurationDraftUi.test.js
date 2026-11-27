'use strict';

const assert = require('node:assert/strict');
const {execFile} = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {promisify} = require('node:util');
const test = require('node:test');

/** Drive the installed webview scripts; only VS Code message transport is replaced. */
function edit_fragment() {
  const root='/project', file=root+'/prj.conf';
  const input={kind:'kconfig',file,text:'CONFIG_ALPHA=y',base:'first',applied:true};
  const target={folder:root,app:root,build:root+'/build',board:'board',method:'cmake',trusted:true,
    inputs:[input],symbols:{items:[]}};
  const check=(ok,step)=>{if(!ok)throw Error(step);};
  const action=key=>$('[data-act="studio:'+key+'"]');
  const type=text=>{const el=$('#studio-text');el.value=text;el.dispatchEvent(new Event('input',{bubbles:true}));};
  const reply=data=>window.dispatchEvent(new MessageEvent('message',{data}));
  try {
    studioView.open(target);
    $('[data-canvas-pane="inspector"]').click();type('CONFIG_ALPHA=n');
    $('#source-draft').open=true;
    $('#studio-text').focus();$('#studio-text').setSelectionRange(3,7,'backward');
    studioView.open({...target});
    check($('#source-draft').open&&document.activeElement===$('#studio-text'),'restore editing focus');
    check($('#studio-text').selectionStart===3&&$('#studio-text').selectionEnd===7&&
      $('#studio-text').selectionDirection==='backward','restore selection');
    const value=$('#field-value');
    value.focus();value.value='custom value';value.dispatchEvent(new Event('input',{bubbles:true}));
    studioView.open({...target});
    check(document.activeElement===$('#field-value')&&$('#field-value').value==='custom value','unstaged field text');
    $('[data-canvas-pane="drafts"]').click();
    check($('.draft-line.remove').textContent.includes('CONFIG_ALPHA=y'),'old value');
    check($('.draft-line.add').textContent.includes('CONFIG_ALPHA=n'),'new value');
    action('save').click();
    const first=requests.at(-1).id;
    check(action('save').disabled,'pending write');
    type('CONFIG_ALPHA=m');
    reply({draft_reply:first.request,base:'second'});
    check($('.draft-line.remove').textContent.includes('CONFIG_ALPHA=n'),'acknowledged baseline');
    check($('.draft-line.add').textContent.includes('CONFIG_ALPHA=m'),'typing preserved');
    check($('.draft-notice').textContent.includes('Saved to project'),'save feedback');
    action('save').click();
    const second=requests.at(-1).id;
    check(second.base==='second'&&second.text==='CONFIG_ALPHA=m','fresh write');
    reply({draft_reply:second.request,error:'external conflict'});
    studioView.open({...target,inputs:[{...input,text:'CONFIG_ALPHA=other',base:'third'}]});
    check(action('save').disabled&&!action('saveAs').disabled,'stale write blocked');
    check($('.draft-line.remove').textContent.includes('CONFIG_ALPHA=other'),'actual external file');
    studioView.open({...target,inputs:[]});
    check(action('save').disabled&&!action('saveAs').disabled,'removed file can be exported');
    action('saveAs').click();
    reply({draft_reply:requests.at(-1).id.request,copy:'/exports/prj-copy.conf'});
    check($('.draft-notice').textContent.includes('/exports/prj-copy.conf'),'copy destination');
    check($('[data-pending-drafts]').textContent==='1','copy leaves draft');
    studioView.open({...target,board:'another board'});
    check($('#canvas-drafts').hidden&&!$('[data-pending-drafts]').textContent,'isolated target');
    document.body.dataset.verdict='passed';
  } catch (error) {document.body.dataset.verdict=error.stack;}
}

const chrome=process.env.ZEPHYR_TEST_CHROME;
test('configuration webview retains pending edits across writes, external changes, exports and target switches',
  {skip:!chrome && 'Set ZEPHYR_TEST_CHROME to run the renderer'},async t=>{
    const temp=await fs.mkdtemp(path.join(os.tmpdir(),'zephyr-draft-review-'));
    t.after(()=>fs.rm(temp,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
    const media=path.resolve(__dirname,'../extension/media');
    const scripts=['design/fuzzy','design/pathDisplay','design/build-context','design/configuration-tree','design/configuration-workspace',
      'kconfigFields','fragmentFields','studioMap','configuration_draft','studioView'];
    const tags=scripts.map(name=>'<script src="'+pathToFileURL(path.join(media,name+'.js')).href+'"></script>').join('');
    const file=path.join(temp,'view.html');
    await fs.writeFile(file,'<!doctype html><html lang="en"><body><main id="main"></main><script>'+
      "let page='configuration',saved={};const stored=()=>saved,persist=v=>Object.assign(saved,v),"+
      "$=s=>document.querySelector(s),requests=[],send=(action,id)=>requests.push({action,id});</script>"+
      tags+'<script>('+edit_fragment.toString()+')()</script></body></html>');
    const {stdout}=await promisify(execFile)(chrome,['--headless','--disable-gpu','--no-first-run','--disable-extensions',
      '--user-data-dir='+path.join(temp,'profile'),'--window-size=1920,1080','--virtual-time-budget=1000','--dump-dom',
      pathToFileURL(file).href],{timeout:30000,windowsHide:true});
    assert.equal(stdout.match(/<body[^>]*data-verdict="([^"]*)"/)?.[1],'passed');
  });
