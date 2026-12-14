'use strict';

const assert=require('node:assert/strict');
const {execFile}=require('node:child_process');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {promisify}=require('node:util');
const chrome=process.env.ZEPHYR_TEST_CHROME;

// Inspect every node of a small geometry fixture using the same pan/zoom events as the workbench.
function framePanorama(page) {
  frame(page.querySelector('.pan-flow-port') || page.querySelector('.pan-viewport'));
  const calls=page.querySelector('.pan-call-port');
  if (calls?.clientWidth && calls.querySelector('.pan-wires')) frame(calls);

  function frame(port) {
    const scene=port.querySelector('.pan-scene'),svg=scene.querySelector('.pan-wires');
    const w=Number(svg.getAttribute('width')),h=Number(svg.getAttribute('height'));
    const scale=Math.min(1,(port.clientWidth-12)/w,(port.clientHeight-12)/h);
    const matrix=()=>new DOMMatrix(getComputedStyle(scene).transform);
    const send=options=>port.dispatchEvent(new WheelEvent('wheel',{...options,cancelable:true}));
    send({ctrlKey:true,deltaY:-Math.log(scale/matrix().a)/.002});
    const {e,f}=matrix();
    send({deltaX:e-(port.clientWidth-w*scale)/2,deltaY:f-(port.clientHeight-h*scale)/2});
  }
}

/** Load the shipped scripts in Chromium at both compact and full desktop widths. */
async function exercise_webview(t,{scripts,styles=[],body='',exercise,input=null,verify,frameGraphs=false}) {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'zephyr-studio-ui-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
  const asset=name=>pathToFileURL(path.resolve(__dirname,'../../extension/media/threadStudio',name)).href;
  const page=path.join(dir,'index.html');
  const html=styles.map(name=>'<link rel="stylesheet" href="'+asset(name+'.css')+'">').join('')+body+
    '<output id="result"></output>'+scripts.map(name=>'<script src="'+asset(name+'.js')+'"></script>').join('')+
    '<script>'+(frameGraphs?framePanorama.toString():'')+'\n(async()=>{try {const payload=await ('+exercise+')('+JSON.stringify(input)+');'+
    'if(payload!==undefined) document.documentElement.dataset.payload=btoa(Array.from(new TextEncoder().encode(JSON.stringify(payload)),n=>String.fromCharCode(n)).join(""));'+
    'result.textContent="OK"} catch(e){result.textContent=e.stack}})()</script>';
  await fs.writeFile(page,'<!doctype html><meta charset="utf-8">'+html);
  for (const width of [600,1920]) {
    const {stdout}=await promisify(execFile)(chrome,['--headless','--disable-gpu','--no-first-run','--virtual-time-budget=2500',
      '--user-data-dir='+path.join(dir,'profile'),'--window-size='+width+',1080','--dump-dom',pathToFileURL(page).href],
    {timeout:30000,windowsHide:true,maxBuffer:4*1024*1024});
    const observed=stdout.match(/<output id="result">([^<]*)/i)?.[1];
    assert.equal(observed,'OK','width '+width+': '+observed);
    if (verify) await verify(JSON.parse(Buffer.from(stdout.match(/ data-payload="([^"]+)"/)[1],'base64').toString('utf8')));
  }
}

module.exports={exercise_webview,browser_required:{skip:!chrome && 'Set ZEPHYR_TEST_CHROME for Chromium'}};
