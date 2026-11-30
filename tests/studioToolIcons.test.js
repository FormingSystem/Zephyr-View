'use strict';

const test=require('node:test');
const {browser_required,exercise_webview}=require('./helpers/studioWebview');

test('designer tools have distinct offline icons and dispatch the action named on each menu item',
  browser_required,t=>exercise_webview(t,{
    scripts:['ui','studioToolbar'],styles:['programView','programEditor'],body:'<header id="commands"></header>',
    exercise:function(){
      const toolbar=document.getElementById('commands'),actions=[];
      ZephyrStudioToolbar.mount(toolbar,(_zh,en)=>en,id=>actions.push(id));
      const menu=toolbar.querySelector('[data-command=umlModeling]').closest('details');
      const summary=menu.querySelector('summary');
      function verifyIcon(control,name) {
        const icon=control.querySelector('[data-icon="'+name+'"]'),style=getComputedStyle(icon);
        if (icon.getAttribute('aria-hidden')!=='true' || !icon.getBoundingClientRect().width ||
            !style.maskImage.includes('data:image/svg+xml') || style.backgroundColor!==getComputedStyle(control).color)
          throw Error('Missing themed icon: '+name);
        return style.maskImage;
      }
      for (const color of ['#202020','#eeeeee','yellow']) {
        toolbar.style.color=color;
        verifyIcon(summary,'tools');
        const masks=new Set();
        for (const [command,name] of [['umlModeling','type-hierarchy'],['analysis','graph'],['liveSource','file-code']]) {
          summary.click();
          const control=menu.querySelector('[data-command="'+command+'"]');
          if (!control.textContent.trim()) throw Error('Missing tool label: '+command);
          masks.add(verifyIcon(control,name));
          control.click();
          if (actions.at(-1)!==command || menu.open) throw Error('Incorrect tool activation: '+command);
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
      const inspector=root.querySelector('.studio-inspector');
      click(inspector.querySelector('summary'));await new Promise(r=>setTimeout(r,0));
      check(actions.at(-1).op==='inspect','open inspector');
      bar.update({...state,inspection:{frameId:19,scopes:[],variables:[{name:'counter',value:'3'}],path:[{ref:2,name:'Locals'}],watches:[]}});
      const form=inspector.querySelector('form');form.querySelector('input').value='counter';click(form.querySelector('button'));
      check(actions.at(-1).op==='watchAdd' && actions.at(-1).id==='counter','watch expression');
      const byLabel=label=>[...inspector.querySelectorAll('button')].find(b=>b.textContent===label);
      click(byLabel('Edit'));const edit=inspector.querySelector('dd form');edit.querySelector('input').value='6';click(edit.querySelector('button'));
      check(actions.at(-1).op==='setValue' && actions.at(-1).id.value==='6','edit variable');
      click(byLabel('Disassemble'));check(actions.at(-1).op==='assembly','instruction navigation');
      bar.update({phase:'running',active:true,sessionId:'A',token:'A:4'});
      check(inspector.hidden,'suspended handles hidden during next step');click(stop);
    }
  }));
