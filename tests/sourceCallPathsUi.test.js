'use strict';

const assert=require('node:assert/strict');
const test=require('node:test');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {promisify}=require('node:util');
const {execFile}=require('node:child_process');
const {inspect_buffer}=require('../extension/liveSourceGraph');

const source=[
  'K_SEM_DEFINE(ready, 0, 1);',
  'void external();',
  'void overloaded(int a) {} void overloaded(float a) {}',
  'void leaf() {',
  '  k_sem_give(&ready);',
  '  leaf();',
  '  external();',
  '  overloaded(2);',
  '}',
  'void worker() {',
  '  leaf();',
  '}',
  'int main() {',
  '  worker();',
  '  return 0;',
  '}',
  ...Array.from({length:48},(_,i)=>'void helper'+i+'() { external(); }'),
  '#define DRIVER_WRAP(value) (value)',
  'void wrapped() {',
  ...Array.from({length:25},(_,i)=>'  DRIVER_WRAP(leaf() + '+i+');'),
  '}',
  'void from_callback(void (*leaf)(int)) {',
  '  leaf(42);',
  '  (*leaf)(43);',
  '}',
  'void print_values() { printf("first"); printf("second"); }'
].join('\n');
const graph=inspect_buffer('example.cpp',source).graph;

test('the lexical index retains distinct overloads on the same line and refuses an ambiguous target',()=>{
  const overloads=graph.symbols.filter(item=>item.name==='overloaded');
  assert.equal(overloads.length,2);
  assert.notEqual(overloads[0].id,overloads[1].id);
  assert.deepEqual(overloads.map(fn=>fn.signature),['overloaded(int a)','overloaded(float a)']);
  const unresolved=graph.calls.find(call=>call.operation==='overloaded');
  assert.equal(unresolved.destination.ambiguous,true);
  assert.equal(unresolved.destination.kind,'reference');
  assert.equal(graph.calls.find(call=>call.operation==='worker').destination.line,10);
  const code='void main() { /*🌲*/ external(); external(); }';
  const sites=inspect_buffer('same_line.c','\r\n'+code).graph.calls;
  assert.deepEqual(sites.map(({line,column})=>[line,column]),[[2,code.indexOf('external')],[2,code.lastIndexOf('external')]]);
});

test('the compiled firmware C++ fixture exposes calls inside out-of-class methods and leaves dynamic dispatch to the provider',async()=>{
  const file=path.join(__dirname,'fixtures/uml-firmware/src/cpp_pipeline.cpp');
  const source=await fs.readFile(file,'utf8'), model=inspect_buffer(file,source).graph;
  const symbols=model.symbols.filter(item=>item.kind==='function').map(item=>item.name);
  assert.deepEqual(symbols,['calibrated_pipeline::calibrated_pipeline','calibrated_pipeline::process','pipeline_run']);
  const read=model.calls.find(item=>item.operation==='c_sensor_read');
  assert.equal(read.source.name,'calibrated_pipeline::process');
  assert.equal(read.line,24);
  const member=model.calls.find(item=>item.operation==='pipeline.process');
  assert.equal(member.source.name,'pipeline_run');
  assert.equal(member.destination.kind,'reference');
  assert.equal(member.lookupName,'process');
  assert.equal(source.split(/\r?\n/)[member.line-1].slice(member.column,member.column+7),'process');
  assert.ok(!model.calls.some(item=>item.operation==='pipeline'));
});

/** Exercise both directions via the shipped renderer with a real C++ lexical graph. */
function exercise(graph,edited) {
  const get=s=>document.querySelector(s),all=s=>[...document.querySelectorAll(s)];
  const check=(ok,msg)=>{if(!ok) throw Error(msg);};
  const origin='file:///src/example.cpp',state={uri:origin,graph,current:7,version:7};
  const jumps=[],definitions=[];
  const view=ZephyrSourceRelations.mount({nav:get('nav'),container:get('main'),t:(_,en)=>en,onLine:l=>jumps.push(l),
    onDefinition:(...evidence)=>definitions.push(evidence)});
  view.update(state);
  get('[data-mode="paths"]').click();
  const direction=()=>get('[aria-label="Call direction"]');
  const root=()=>get('[aria-label="Root function"]');
  const visible=s=>all('.call-step '+s).map(item=>item.textContent);
  check(root().selectedOptions[0].textContent.includes('main'),'default root main');
  check([...root().options].some(option=>option.textContent.includes('overloaded(float a)')),'disambiguate same-line overloads in the root selector');
  get('[aria-label="Expand worker"]').click();
  get('[aria-label="Expand leaf"]').click();
  check(visible('small').includes('Recursive'),'recursion guarded');
  check(visible('small').includes('Ambiguous definition'),'ambiguous overload stays at the call site');
  check(visible('small').includes('Unresolved definition'),'external stays unresolved');
  check(visible('small').includes('Zephyr API'),'Zephyr synchronization call leaf');
  check(get('.call-site[data-source-line="5"]').closest('ul').firstChild.textContent.includes('k_sem_give'),'preserve written call order across kernel and ordinary functions');
  get('.call-definition[data-source-line="7"]').click();
  check(String(definitions[0])==='7,external,2' && !jumps.length,'the language provider receives exact use-site location');
  get('.call-site[data-source-line="5"]').click();
  check(jumps.at(-1)===5,'signal call evidence');
  check(view.focus_selection() && document.activeElement.dataset.sourceLine==='5','return to same evidence');
  view.update({...state});
  check(document.activeElement.dataset.sourceLine==='5','unchanged graph retains keyboard focus on refresh');
  root().value=root().querySelectorAll('option')[0].value;
  root().dispatchEvent(new Event('change'));
  const leave_focus=get('#reader');leave_focus.focus();
  check(view.follow_line(14,origin,origin) && jumps.length===1 && document.activeElement===leave_focus,'follow from source without reentry or focus theft');
  check(view.follow_line(15,origin,origin) && get('.call-function[aria-pressed="true"]').dataset.sourceLine==='13','source inside definition reveals enclosing main');
  check(!view.follow_line(2,origin,origin),'a file-level prototype must not reveal the preceding function');
  const leaf=[...root().options].find(o=>o.textContent.startsWith('leaf ·'));
  root().value=leaf.value;root().dispatchEvent(new Event('change'));
  direction().value='incoming';direction().dispatchEvent(new Event('change'));
  get('[aria-label="Expand worker"]').click();
  check(visible('.call-function').includes('main · L13'),'inverse path to main');
  check(!visible('.call-function').some(name=>name.startsWith('wrapped ·')),'the unevaluated leaf spelling does not add a caller');
  check(!visible('.call-function').some(name=>name.startsWith('from_callback ·')),'a callback parameter does not call the same-name function');
  check(view.follow_line(14,origin,origin),'incoming call line');
  view.update({...state,version:8,current:8,graph:edited});
  check(root().selectedOptions[0].textContent.startsWith('leaf ·') && direction().value==='incoming','edits above the selected function preserve the root and direction');
  view.update(state);
  const wrapped=[...root().options].find(option=>option.textContent.startsWith('wrapped ·'));
  root().value=wrapped.value;root().dispatchEvent(new Event('change'));
  direction().value='outgoing';direction().dispatchEvent(new Event('change'));
  const wrapped_rows=()=>all('.call-step');
  check(wrapped_rows().length===24,'paginate opaque invocations in source order');
  get('.call-tree button.more').click();
  const last_row=wrapped_rows()[24],last_site=last_row.querySelector('.call-site');
  check(last_row.textContent.includes('DRIVER_WRAP'),'show written wrapper spelling');
  check([last_row.textContent,last_site.title].some(text=>text.includes('leaf() + 24')),'show written arguments');
  check(!last_row.querySelector('.call-expand,.call-function,.call-definition'),'macro has no inferred callee or definition');
  const last_line=graph.macroSites.at(-1).line;
  last_site.click();
  check(jumps.at(-1)===last_line,'open the macro spelling in the source');
  check(view.follow_line(last_line,origin,origin) && get('.call-site[aria-pressed="true"]').dataset.sourceLine===String(last_line),'source selects the same macro');
  root().value=[...root().options].find(option=>option.textContent.startsWith('from_callback ·')).value;
  root().dispatchEvent(new Event('change'));
  const indirect_rows=all('.call-step');
  check(indirect_rows.length===2 && indirect_rows.every(row=>row.textContent.includes('Indirect call · check target') &&
    !row.querySelector('.call-expand,.call-function,.call-definition')),'callback sites remain unresolved and navigable');
  check(indirect_rows[1].querySelector('code').textContent==='(*leaf)(43)','explicit dereference retains its spelling and arguments');
  const callback_line=graph.calls.find(call=>call.operation==='(*leaf)').line;
  indirect_rows[1].querySelector('.call-site').click();
  check(jumps.at(-1)===callback_line,'explicit callback opens its use site');
  get('[data-mode="calls"]').click();
  const search=get('.source-filter input');
  search.value='from_callback indirect';search.dispatchEvent(new Event('input'));
  check(all('.file-call-group[data-direction="indirect"] .file-call-site').length===2 && !get('.file-call-group .call-definition'),'call sites distinguish indirect calls');
  search.value='helper47 external';search.dispatchEvent(new Event('input'));
  check(all('.file-call-group').length===1 && get('.file-call-group').textContent.includes('helper47'),'find call after first 40');
  search.value='print_values printf';search.dispatchEvent(new Event('input'));
  const sites=all('.file-call-site');
  check(sites.length===2 && all('.file-call-group').length===1 && sites[1].textContent.includes('"second"'),'one relationship and two sets of arguments');
  sites[0].click();
  check(view.follow_line(Number(sites[1].dataset.sourceLine),origin,origin,Number(sites[1].dataset.column)) &&
    sites[1].getAttribute('aria-pressed')==='true','select the second same-line call by column');
  view.update({...state,uri:'file:///src/other.cpp'});
  check(!get('[data-source-pick][aria-pressed="true"]') && !view.follow_line(14,origin,origin),'old file cannot select new target');
}

const chrome=process.env.ZEPHYR_TEST_CHROME;
test('direct C/C++ paths navigate call sites, declarations, callers, recursion and keyboard selection across refreshes',
  {skip:!chrome && 'Set ZEPHYR_TEST_CHROME for Chromium'},async t=>{
    const dir=await fs.mkdtemp(path.join(os.tmpdir(),'zephyr-call-paths-'));
    t.after(()=>fs.rm(dir,{recursive:true,force:true,maxRetries:6,retryDelay:100}));
    const asset=name=>pathToFileURL(path.resolve(__dirname,'../extension/media/threadStudio',name+'.js')).href;
    const scripts=['ui','classDiagram','call_paths','sourceRelations'].map(name=>'<script src="'+asset(name)+'"></script>').join('');
    const page=path.join(dir,'call-paths.html');
    await fs.writeFile(page,'<!doctype html><nav></nav><main></main><textarea id="reader"></textarea><output id="result"></output>'+scripts+
      '<script>try{('+exercise+')('+JSON.stringify(graph)+','+JSON.stringify(inspect_buffer('example.cpp','int inserted;\n'+source).graph)+');result.textContent="OK"}catch(e){result.textContent=e.message}</script>');
    const {stdout}=await promisify(execFile)(chrome,['--headless','--disable-gpu','--no-first-run',
      '--user-data-dir='+path.join(dir,'profile'),'--window-size=1920,1080','--dump-dom',pathToFileURL(page).href],{timeout:30000,windowsHide:true});
    assert.equal(stdout.match(/<output id="result">([^<]*)<\/output>/)?.[1],'OK');
  });
