'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');

function controls() {
  const listeners = {};
  const module = {exports:{}};
  const file = require.resolve('../design/toolchain-controls');
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
    module, ZephyrPathDisplay:require('../design/pathDisplay'), tr:(_, english)=>english, esc:String, b:(label, action)=>action+label,
    document:{addEventListener:(type, handler)=>{listeners[type]=handler;}}
  }, {filename:file});
  return {...module.exports, listeners};
}

test('choosing a target compiler is explicit and original CMake definitions remain visible', () => {
  const {compiler_selection, listeners} = controls();
  const submitted = [];
  const picker = new compiler_selection((scope, id)=>submitted.push([scope, id]));
  const sdk = {id:'sdk:gnu', source:'sdk', label:'SDK GCC', path:'/sdk/bin/gcc', compatibility:'sdk'};
  const cross = {id:'external', source:'path', label:'External GCC', path:'/local/bin/gcc', compatibility:'unverified'};
  const state = {trusted:true, folder:'app', compilerChoices:{scope:'target-a', mode:'sdk', recommendedId:sdk.id, options:[sdk,cross]}};
  assert.match(picker.render(state), /Local recommendation.*SDK architecture component/);
  const select = {value:cross.id}, apply = {}, path = {};
  const form = {querySelector:key=>({'select':select,'[data-apply-compiler]':apply,'[data-compiler-path]':path})[key]};
  picker.change(form);
  assert.match(path.innerHTML, /Compatibility unverified/);
  assert.deepEqual(submitted, []);
  assert.match(picker.render({...state, compilerChoices:{...state.compilerChoices, scope:'target-b'}}), /value="auto" selected/);
  assert.match(picker.render(state), /value="external" selected/);
  listeners.click({target:{closest:key=>key==='[data-apply-compiler]'?{closest:()=>form}:null}});
  assert.deepEqual(submitted, [['target-a','external']]);
  const explicit = picker.render({...state, compilerChoices:{...state.compilerChoices, reason:'explicit', requested:'CMAKE_C_COMPILER=custom'}});
  assert.match(explicit, /value="external" selected/);
  assert.match(explicit, /CMAKE_C_COMPILER=custom/);
  assert.doesNotMatch(explicit, /data-target-compiler="compilerBrowse" disabled|Local recommendation/);
  const saved = picker.render({...state, compilerChoices:{...state.compilerChoices, overridden:true, options:[sdk,{...cross,selected:true}],
    requested:'CMAKE_C_COMPILER=custom', requestedDefinitions:['CMAKE_C_COMPILER=custom','CROSS_COMPILE=private-']}});
  assert.match(saved, /Selected for this target/);
  assert.match(saved, /Original project definitions/);
  assert.match(saved, /CMAKE_C_COMPILER=custom\nCROSS_COMPILE=private-/);
  select.value = 'auto';
  picker.change(form);
  assert.equal(apply.disabled, false);
  assert.doesNotMatch(path.innerHTML, /\/local\/bin\/gcc|Configured by CMake/);
  listeners.click({target:{closest:key=>key==='[data-apply-compiler]'?{closest:()=>form}:null}});
  assert.deepEqual(submitted.at(-1), ['target-a','auto']);
});

test('an existing driver with a new versioned ID is an editable preview until Apply',()=>{
  const {compiler_selection,listeners}=controls();
  const submitted=[];
  const picker=new compiler_selection((scope,id)=>submitted.push([scope,id]));
  const sdk={id:'sdk:gnu@/sdk/old',path:'/sdk/old/bin/gcc',source:'sdk',label:'old GCC'};
  const other={...sdk,id:'sdk:gnu@/sdk/other',path:'/sdk/other/bin/gcc',label:'other GCC'};
  const model={scope:'board',mode:'sdk',overridden:true,reason:'versions',recommendedId:sdk.id,options:[other,sdk]};
  const render=extra=>picker.render({trusted:true,folder:'app',compilerChoices:{...model,...extra}});
  assert.match(render({recommendedId:undefined}),/Saved selection currently unavailable/);
  const html=render();
  assert.match(html,/Pending selection.*old\/bin\/gcc/);
  assert.match(html,/value="sdk:gnu@\/sdk\/old" selected/);
  assert.doesNotMatch(html,/data-apply-compiler disabled|Saved selection currently unavailable/);
  const select={value:other.id},apply={},path={};
  const form={querySelector:key=>({'select':select,'[data-apply-compiler]':apply,'[data-compiler-path]':path})[key]};
  picker.change(form);
  assert.match(render(),/value="sdk:gnu@\/sdk\/other" selected/);
  assert.deepEqual(submitted,[]);
  listeners.click({target:{closest:key=>key==='[data-apply-compiler]'?{closest:()=>form}:null}});
  assert.deepEqual(submitted,[['board',other.id]]);
});

test('large compiler catalogs resolve duplicate labels in one pass and only disambiguate collisions',()=>{
  const {compiler_selection}=controls();
  let reads=0;
  const options=Array.from({length:512},(_,i)=>({
    id:String(i), path:'/sdk/'+i+'/bin/cc', get label(){reads++;return i<2?'Clang':'GCC '+i;}
  }));
  const picker=new compiler_selection();
  const render=()=>picker.render({folder:'app',trusted:true,compilerChoices:{scope:'scope',options}});
  const folded=render();
  assert.match(folded,/data-deferred/);
  assert.equal(folded.match(/<option /g).length,1);
  assert.equal(reads,0);
  const html=picker.options('auto',true);
  assert.match(html,/Clang · \/sdk\/0\/bin\/cc/);
  assert.match(html,/Clang · \/sdk\/1\/bin\/cc/);
  assert.doesNotMatch(html,/GCC 2 · \/sdk/);
  assert.ok(reads<=options.length*4,'avoid rescanning the full SDK catalog per option');
  options.shift();
  render();
  assert.doesNotMatch(picker.options('auto',true),/Clang · \/sdk/,'discard old duplicate names on refresh');
});

test('CMake readback shares a path only when the host confirms the displayed candidate was used', () => {
  const {compiler_selection} = controls();
  const picker = new compiler_selection();
  const old = {id:'sdk', label:'SDK GCC', path:'/sdk/gcc', compatibility:'configured'};
  const other = {id:'other', label:'External GCC', path:'/other/gcc', compatibility:'architecture'};
  const state = {trusted:true, folder:'app', compilerChoices:{scope:'A', configured:old.path, recommendedId:old.id, options:[old,other]}};
  const confirmed = picker.render(state);
  assert.equal(confirmed.split(old.path).length-1, 1);
  assert.match(confirmed, /<strong>gcc<\/strong><small>Configured by CMake · CMakeCache.txt · CMAKE_C_COMPILER/);
  const draft = picker.path('other');
  assert.match(draft, /Configured by CMake.*\/sdk\/gcc.*Pending selection.*\/other\/gcc/);
  // Matching text without the host's configured evidence cannot merge a candidate and a readback.
  other.path=old.path;
  assert.equal(picker.path('other').split(old.path).length-1, 2);
});

test('compiler identity is visible before the picker, including different cached and recommended executables',()=>{
  const {compiler_selection}=controls(),picker=new compiler_selection();
  const candidate={id:'sdk',source:'sdk',compatibility:'sdk',label:'GNU',path:'D:\\SDK tools\\bin\\arm-zephyr-eabi-gcc.exe'};
  const model={scope:'target',options:[candidate],recommendedId:candidate.id};
  const render=extra=>picker.render({page:'build',folder:'app',trusted:true,compilerChoices:{...model,...extra}});
  const fresh=render({});
  assert.match(fresh, /<strong>arm-zephyr-eabi-gcc\.exe<\/strong><small>Local recommendation · Zephyr SDK/);
  assert.ok(fresh.indexOf('D:/SDK tools/bin/arm-zephyr-eabi-gcc.exe') < fresh.indexOf('<select'));
  assert.doesNotMatch(fresh, /Configured by CMake/);
  const changed=render({configured:'/opt/llvm/bin/clang'});
  assert.match(changed, /<strong>clang<\/strong>.*CMakeCache.txt · CMAKE_C_COMPILER.*\/opt\/llvm\/bin\/clang.*arm-zephyr-eabi-gcc\.exe/);
  const partial=render({incompleteCompiler:'/opt/llvm/bin/clang'});
  assert.match(partial,/Cache entry from incomplete configuration/);
  assert.doesNotMatch(partial,/Configured by CMake/);
  assert.doesNotMatch(render({options:[],reason:'architecture'}), /arm-zephyr-eabi-gcc|Configured by CMake/);
});

test('optional roots and historical tool prefixes stay discoverable without requiring either', () => {
  const {external_prefix_details, board_root_details} = controls();
  const state = {folder:'app', trusted:true, compilerChoices:{mode:'sdk'}, environmentRows:[]};
  assert.equal(external_prefix_details(state), '');
  const board = board_root_details(state);
  assert.match(board, /<details[^>]*><summary>Custom board directories/);
  assert.match(board, /Built-in boards are discovered automatically/);
  assert.doesNotMatch(board, /Unset|Required|Missing/);
  const root = '/support';
  const roots = board_root_details({...state, extraRoots:[root],
    environmentRows:[{name:'BOARD_ROOT', value:root, cached:root, source:'override'}],
    buildVariables:{rows:[{name:'BOARD_ROOT', planned:{source:'-D', value:root}}]}});
  assert.equal(roots.match(/<code>\/support<\/code>/g).length, 1);
  assert.match(roots, /-DBOARD_ROOT.*Last configured/);
  const legacy = external_prefix_details({...state, overrides:['CROSS_COMPILE'],
    environmentRows:[{name:'CROSS_COMPILE', value:'tools/arm-', source:'override', cached:'original/arm-'}]});
  assert.match(legacy, /tools\/arm-/);
  assert.match(legacy, /original\/arm-/);
  assert.match(legacy, /setup:inherit:CROSS_COMPILE/);
  assert.doesNotMatch(legacy, /setup:edit:CROSS_COMPILE/);
  const firstPrefix = external_prefix_details({...state, environmentRows:[
    {name:'ZEPHYR_TOOLCHAIN_VARIANT', value:'cross-compile', source:'override'}
  ]});
  assert.match(firstPrefix, /setup:edit:CROSS_COMPILE/);
  assert.match(firstPrefix, /setup:path:CROSS_COMPILE/);
  assert.equal(external_prefix_details({...state, compilerChoices:{mode:'cross'}}), '');
});

test('compiler paths and root labels use forward slashes while selection and removal keep the host value', () => {
  const {compiler_selection,board_root_details}=controls();
  const root='C:\\工具\\boards';
  const gcc='D:\\SDK\\bin\\gcc.exe';
  const options=[{id:gcc,path:gcc,label:'GCC'},{id:'another',path:'C:\\sdk\\gcc.exe',label:'GCC'}];
  const html=new compiler_selection().render({folder:'app',trusted:true,compilerChoices:{scope:'s',options,recommendedId:gcc}});
  assert.ok(html.includes('value="'+gcc+'"'));
  assert.ok(html.includes('GCC · D:/SDK/bin/gcc.exe'));
  assert.ok(html.includes('<code>D:/SDK/bin/gcc.exe</code>'));
  const roots=board_root_details({extraRoots:[root],environmentRows:[{name:'BOARD_ROOT',cached:'C:/工具/boards'}]});
  assert.equal(roots.split('<code>C:/工具/boards</code>').length-1,1);
  assert.ok(roots.includes('data-remove-board-root="'+root+'"'));
});

test('an LLVM recommendation offers a scoped action without overriding explicit or busy builds',()=>{
  const {compiler_selection,listeners}=controls();
  const submitted=[];
  const picker=new compiler_selection((scope,id)=>submitted.push([scope,id]));
  const llvm={id:'sdk:llvm',source:'sdk',family:'llvm',label:'LLVM',path:'/sdk/llvm/bin/clang',compatibility:'sdk'};
  const model={scope:'example',mode:'sdk',variant:'zephyr',recommendedId:llvm.id,options:[llvm]};
  const render=(fields={},busy=false)=>picker.render({trusted:true,folder:'app',compilerChoices:{...model,...fields},busy});
  assert.match(render({},true),/data-use-sdk="sdk:llvm" disabled/);
  assert.doesNotMatch(render({requested:'ZEPHYR_TOOLCHAIN_VARIANT=armclang'}),/data-use-sdk/);
  assert.doesNotMatch(render({variant:'zephyr\/llvm'}),/data-use-sdk/);
  assert.match(render(),/data-use-sdk="sdk:llvm">Use LLVM/);
  const click=id=>listeners.click({target:{closest:key=>key==='[data-use-sdk]'?{dataset:{useSdk:id}}:null}});
  click('sdk:gnu');
  assert.deepEqual(submitted,[]);
  click('sdk:llvm');
  assert.deepEqual(submitted,[['example','sdk:llvm']]);
});

test('the target toolchain card offers controls for the actual input source', () => {
  const {compiler_selection} = controls();
  const picker = new compiler_selection();
  const name = 'IAR_TOOLCHAIN_PATH';
  const row = {name,planned:{source:'env',value:'/vendor/iar'},configured:{value:'/old'},matches:false};
  const state = {trusted:true,folder:'/app',overrides:[name],environmentRows:[{name,source:'override',value:'/private'}],
    compilerChoices:{scope:'app',options:[],variant:'iar',directoryKey:name},buildVariables:{rows:[row]}};
  const initial = picker.render(state);
  assert.match(initial,/Workspace override.*\/vendor\/iar.*Last configured.*\/old.*Directory changed/);
  assert.match(initial,/setup:edit:IAR_TOOLCHAIN_PATH.*setup:path:IAR_TOOLCHAIN_PATH.*setup:inherit:IAR_TOOLCHAIN_PATH/);
  row.matches=true;
  row.configured.value=row.planned.value;
  assert.equal(picker.render(state).split('/vendor/iar').length,2);
  row.planned={source:'-D',hidden:true};
  delete row.matches;
  const explicit = picker.render(state);
  assert.match(explicit,/Value hidden.*build-fix:definition-IAR_TOOLCHAIN_PATH/);
  assert.doesNotMatch(explicit,/setup:|private/);
  assert.doesNotMatch(picker.render({...state,trusted:false}),/IAR_TOOLCHAIN_PATH/);
});

test('shared C and ASM driver is shown once, retaining the distinct C++ compiler and status',()=>{
  const picker=new (controls().compiler_selection)();
  const shared={file:'/sdk/bin/clang',languages:['C','ASM']};
  const other={file:'/other/bin/clang',languages:['C++']};
  const model={scope:'project',drivers:[shared,other],configured:shared.file,recommendedId:'llvm',
    options:[{id:'llvm',label:'SDK LLVM',path:shared.file,compatibility:'configured',source:'sdk'}]};
  const render=()=>picker.render({trusted:true,folder:'app',compilerChoices:model});
  assert.equal(render().split('/sdk/bin/clang').length,2);
  assert.match(render(),/C \/ ASM · CMakeCache.txt · Local recommendation.*C\+\+ · CMakeCache.txt.*\/other\/bin\/clang/);
  Object.assign(model,{drivers:[other],incomplete:true,configured:undefined,options:[]});
  assert.match(render(),/incomplete configuration · C\+\+ .*\/other\/bin\/clang/);
  assert.doesNotMatch(render(),/Configured by CMake/);
});
