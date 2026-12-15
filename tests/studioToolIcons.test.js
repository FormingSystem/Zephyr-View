'use strict';

const test=require('node:test');
const {browser_required,exercise_webview}=require('./helpers/studioWebview');

test('designer commands are visible and clickable with distinct themed icons in both window sizes',
  browser_required,t=>exercise_webview(t,{
    scripts:['ui','studioToolbar'],styles:['programView','programEditor'],body:'<header id="commands"></header>',
    exercise:function(){
      const toolbar=document.getElementById('commands'),actions=[];
      ZephyrStudioToolbar.mount(toolbar,(_zh,en)=>en,id=>actions.push(id));
      for (const command of ['new','open','save','copy','demo','text','export','apply','umlModeling','analysis','liveSource','window']) {
        const control=toolbar.querySelector('[data-command="'+command+'"]'),rect=control.getBoundingClientRect();
        if (!control.checkVisibility() || control.closest('details') || !rect.width || rect.left<0 || rect.right>innerWidth)
          throw Error('Not visible in toolbar: '+command);
        control.click();if(actions.at(-1)!==command) throw Error('Wrong action: '+command);
      }
      function verifyIcon(control,name) {
        const icon=control.querySelector('[data-icon="'+name+'"]'),style=getComputedStyle(icon);
        if (icon.getAttribute('aria-hidden')!=='true' || !icon.getBoundingClientRect().width ||
            !style.maskImage.includes('data:image/svg+xml') || style.backgroundColor!==getComputedStyle(control).color)
          throw Error('Missing themed icon: '+name);
        return style.maskImage;
      }
      for (const color of ['#202020','#eeeeee','yellow']) {
        toolbar.style.color=color;
        const masks=new Set();
        for (const [command,name] of [['umlModeling','type-hierarchy'],['analysis','graph'],['liveSource','file-code']]) {
          const control=toolbar.querySelector('[data-command="'+command+'"]');
          if (!control.textContent.trim()) throw Error('Missing tool label: '+command);
          masks.add(verifyIcon(control,name));
          control.click();
          if (actions.at(-1)!==command) throw Error('Incorrect tool activation: '+command);
        }
        if (masks.size!==3) throw Error('Identical icons for distinct tools');
      }
    }
  }));

test('studio exposes cancel during launch, stop during a step, and frame-bound inspection from the toolbar',
  browser_required,t=>exercise_webview(t,{
    scripts:['ui','studioToolbar'],styles:['programView','programEditor'],body:'<header id="commands"></header>',
    exercise:async function(){
      const actions=[],root=document.getElementById('commands');
      const bar=ZephyrStudioToolbar.mount(root,(_zh,en)=>en,(action,fields)=>actions.push({action,...fields}));
      const click=element=>{
        if (!element || !element.getBoundingClientRect().width || element.disabled) throw Error('Control is unavailable');
        element.click();
      };
      const check=(ok,why)=>{if (!ok) throw Error(why);};
      bar.trust(true);bar.update({phase:'starting',launchId:'launch-1'});
      const stop=root.querySelector('[data-debug="stop"]');
      click(stop);check(stop.textContent==='Cancel launch' && actions.at(-1).launchId==='launch-1','cancel launch identity');
      bar.update({active:true,sessionId:'A',phase:'running',token:'A:2'});
      click(stop);check(actions.at(-1).op==='stop' && actions.at(-1).sessionId==='A','session stop');
      const frame={id:19,name:'handler',line:8,path:'/src/handler.c'};
      const state={phase:'stopped',active:true,paused:true,sessionId:'A',token:'A:3',frame,frames:[frame],thread:{id:9},
        capabilities:{supportsReadMemoryRequest:true,supportsDisassembleRequest:true,supportsSetVariable:true}};
      bar.update(state);
      for (const op of ['continue','next','stepIn','stepOut','frame','stop']) {
        const action=root.querySelector('[data-debug="'+op+'"]');click(action);
        check(!action.closest('details') && actions.at(-1).op===op && actions.at(-1).sessionId==='A','direct debug control '+op);
      }
      const inspector=root.querySelector('.studio-inspector');
      click(root.querySelector('[data-debug-panel=inspector]'));await new Promise(r=>setTimeout(r,0));
      check(actions.at(-1).op==='inspect','open inspector');
      bar.update({...state,inspection:{frameId:19,scopes:[],variables:[{name:'counter',value:'3'}],path:[{ref:2,name:'Locals'}],watches:[]}});
      const form=inspector.querySelector('form');form.querySelector('input').value='counter';click(form.querySelector('button'));
      check(actions.at(-1).op==='watchAdd' && actions.at(-1).id==='counter','watch expression');
      const byLabel=label=>[...inspector.querySelectorAll('button')].find(b=>b.textContent===label);
      click(byLabel('Edit'));const edit=inspector.querySelector('dd form');edit.querySelector('input').value='6';click(edit.querySelector('button'));
      check(actions.at(-1).op==='setValue' && actions.at(-1).id.value==='6','edit variable');
      click(byLabel('Disassemble'));check(actions.at(-1).op==='assembly','instruction navigation');
      const stack=root.querySelector('[data-debug-panel=stack]');
      const beforePreview=actions.length;
      click(stack);check(inspector.hidden && root.querySelector('.studio-stack').checkVisibility() &&
        actions.length===beforePreview,'preview stack without closing inspection');
      click(root.querySelector('[data-frame="19"]'));
      check(stack.getAttribute('aria-expanded')==='true' && actions.at(-1).op==='frame' &&
        actions.at(-1).id===19,'preview source without losing the way back to inspection');
      click(root.querySelector('.studio-back-inspector'));
      check(!inspector.hidden && actions.length===beforePreview+1,'return to the inspected variables without a reload');
      click(root.querySelector('[data-debug-panel=inspector]'));
      check(actions.at(-1).op==='inspectClose','closing the inspector releases the inspection');
      click(stack);
      click(root.querySelector('[data-frame="19"]'));check(stack.getAttribute('aria-expanded')==='false' &&
        actions.at(-1).op==='frame' && actions.at(-1).id===19,'jump to selected stack frame and collapse panel');
      bar.update({phase:'running',active:true,sessionId:'A',token:'A:4'});
      check(inspector.hidden,'suspended handles hidden during next step');click(stop);
    }
  }));
