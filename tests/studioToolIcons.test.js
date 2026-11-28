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
