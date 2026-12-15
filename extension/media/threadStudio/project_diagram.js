'use strict';

globalThis.ZephyrProjectDiagram=(()=>{
  const svg=(tag,attrs={})=>{
    const node=document.createElementNS('http://www.w3.org/2000/svg',tag);
    for (const [key,value] of Object.entries(attrs)) node.setAttribute(key,String(value));
    return node;
  };
  let sequence=0;
  function layer(name) {
    const id='zv-diagram-arrow-'+(++sequence);
    const root=svg('svg',{class:name+' diagram-wires',role:'group'});
    const marker=svg('marker',{id,viewBox:'0 0 10 10',refX:9,refY:5,markerWidth:8,markerHeight:8,markerUnits:'userSpaceOnUse',orient:'auto-start-reverse'});
    marker.append(svg('path',{d:'M1 1 L9 5 L1 9 Z',fill:'context-stroke'}));
    const defs=svg('defs');defs.append(marker);root.append(defs);
    return {root,marker:'url(#'+id+')'};
  }

  // Compare distances only among paths under the pointer. Painting order is ambiguous at a crossing.
  const measure=document.createElement('canvas').getContext('2d');
  function nearest(event, fallback) {
    if (!event.detail || !measure) return fallback;
    const paths=document.elementsFromPoint(event.clientX,event.clientY)
      .filter(n=>n.classList.contains('diagram-hit') && n.ownerSVGElement===fallback.ownerSVGElement);
    if (paths.length<2) return paths[0]?.parentNode || fallback;
    const local=new DOMPoint(event.clientX,event.clientY).matrixTransform(fallback.getScreenCTM().inverse());
    const choices=paths.map(hit=>{
      const shape=new Path2D(hit.getAttribute('d'));
      let lo=0,hi=parseFloat(getComputedStyle(hit).strokeWidth)+1;
      for (let i=0;i<8;i++) {
        const mid=(lo+hi)/2;measure.lineWidth=mid;
        if (measure.isPointInStroke(shape,local.x,local.y)) hi=mid;else lo=mid;
      }
      return {group:hit.parentNode,distance:hi};
    }).sort((a,b)=>a.distance-b.distance);
    const tied=choices.filter(c=>c.distance-choices[0].distance<.6);
    const previous=tied.findIndex(c=>c.group.getAttribute('aria-pressed')==='true');
    return tied[(previous+1)%tied.length].group;
  }

  // Order attachment points by the opposite row so sibling paths leave a card in reading order.
  function portHeight(height,index,count) {
    const inset=Math.min(8,height/4);
    return inset+(height-2*inset)*(index+1)/(count+1);
  }

  function endpoints(from,to,kind) {
    if (kind==='overlap') return from+' — '+to;
    return from+(kind==='readwrite'?' ↔ ':' → ')+to;
  }

  function wire(layer,{d,kind,label,key,pick,selected=false,classes=''}) {
    const line=svg('g',{class:'diagram-edge '+classes,'data-edge':key,'data-kind':kind,
      role:'button',tabindex:0,'aria-label':label,'aria-pressed':selected});
    const ink=svg('path',{d,class:'diagram-ink function-edge-ink'});
    if (kind!=='overlap') ink.setAttribute('marker-end',layer.marker);
    if (kind==='readwrite') ink.setAttribute('marker-start',layer.marker);
    const hit=svg('path',{d,class:'diagram-hit function-edge-hit'});
    line.append(ink,hit);line.dataset.tip=label;
    line.addEventListener('diagram-pick',pick);
    line.onclick=e=>nearest(e,line).dispatchEvent(new Event('diagram-pick'));
    line.onkeydown=e=>{
      if (e.key==='Enter' || e.key===' ') {e.preventDefault();pick();}
    };
    layer.root.append(line);return line;
  }

  // Use a canvas-local tooltip so hovering does not take focus or move the source editor.
  function hover(canvas,delay=0) {
    const tip=document.createElement('div');tip.className='diagram-tooltip';tip.hidden=true;tip.setAttribute('role','tooltip');
    canvas.append(tip);
    let last,timer;
    function close(){clearTimeout(timer);tip.hidden=true;last=undefined;}
    canvas.addEventListener('pointerover',event=>{
      const node=event.target.closest('[data-tip]');
      if (!node || !canvas.contains(node)) {close();return;}
      if (last===node) return;
      close();last=node;
      const show=()=>{
        if (!node.isConnected) return;
        tip.textContent=node.dataset.tip;tip.hidden=false;
        const rect=canvas.getBoundingClientRect(),px=event.clientX-rect.left,py=event.clientY-rect.top;
        tip.style.left=Math.max(4,Math.min(px+12,canvas.clientWidth-tip.offsetWidth-4))+'px';
        tip.style.top=(py+tip.offsetHeight+18<=canvas.clientHeight?py+14:Math.max(4,py-tip.offsetHeight-10))+'px';
      };
      if (delay) timer=setTimeout(show,delay);else show();
    });
    for (const event of ['pointerleave','pointerdown','wheel']) canvas.addEventListener(event,close);
    return close;
  }
  let dismiss;
  function actions(node,items) {
    function show(event) {
      const options=items();
      if (!options.length) return;
      event.preventDefault();event.stopPropagation();dismiss?.();
      const menu=document.createElement('div');menu.className='diagram-menu';menu.setAttribute('role','menu');
      const close=()=>{
        menu.remove();document.removeEventListener('pointerdown',outside,true);
        window.removeEventListener('blur',close);window.removeEventListener('resize',close);dismiss=undefined;
      };
      const outside=e=>{if (!menu.contains(e.target)) close();};
      for (const [text,action] of options) {
        const item=document.createElement('button');item.type='button';item.setAttribute('role','menuitem');item.textContent=text;
        item.onclick=()=>{close();if (node.isConnected && node.checkVisibility()) action();};menu.append(item);
      }
      menu.onkeydown=e=>{
        if (e.key==='Escape' || e.key==='Tab') {close();node.focus();e.preventDefault();return;}
        if (!['ArrowDown','ArrowUp'].includes(e.key)) return;
        const i=[...menu.children].indexOf(document.activeElement),n=menu.children.length;
        menu.children[(i+n+(e.key==='ArrowDown'?1:-1))%n].focus();e.preventDefault();
      };
      document.body.append(menu);
      const rect=node.getBoundingClientRect();
      const x=event.clientX || rect.left,y=event.clientY || rect.bottom;
      menu.style.left=Math.max(0,Math.min(x,innerWidth-menu.offsetWidth-4))+'px';
      menu.style.top=Math.max(0,Math.min(y,innerHeight-menu.offsetHeight-4))+'px';
      dismiss=close;menu.firstElementChild.focus({preventScroll:true});
      document.addEventListener('pointerdown',outside,true);window.addEventListener('blur',close);window.addEventListener('resize',close);
    }
    node.addEventListener('contextmenu',show);
    node.addEventListener('keydown',e=>{if (e.key==='ContextMenu' || (e.key==='F10' && e.shiftKey)) show(e);});
  }
  function history(host, fallback) {
    let list=[],index=-1,restoring=false;
    function visit(key,restore) {
      if (restoring || list[index]?.key===key) return;
      list.splice(index+1);list.push({key,restore});index=list.length-1;
    }
    function go(step) {
      restoring=true;
      try {
        for (let i=index+step;i>=0 && i<list.length;i+=step) {
          if (list[i].restore()!==false) {index=i;return;}
        }
        fallback?.(step);
      } finally {restoring=false;}
    }
    function withoutVisit(action) {
      const previous=restoring;
      restoring=true;
      try {return action();} finally {restoring=previous;}
    }
    host.addEventListener('keydown',e=>{
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || !['ArrowLeft','ArrowRight'].includes(e.key)) return;
      e.preventDefault();e.stopPropagation();go(e.key==='ArrowLeft'?-1:1);
    },true);
    // A cross-view return can outlive several selections in the destination diagram.
    function returnPoint() {
      const entry=list[index];
      return entry && (()=>withoutVisit(()=>{
        if (entry.restore()===false) return false;
        const at=list.indexOf(entry);if (at>=0) index=at;
        return true;
      }));
    }
    return {visit,go,withoutVisit,returnPoint};
  }

  function camera(port,scene,t,bounds,changed=()=>{},focusTargets=()=>[]) {
    const {el,button}=ThreadStudioUI;
    const cam={x:0,y:0,scale:1,fitted:false},output=el('output');
    port.classList.add('diagram-canvas');port.tabIndex=0;
    scene.classList.add('diagram-scene');
    function apply() {
      scene.style.transform='translate('+cam.x+'px,'+cam.y+'px) scale('+cam.scale+')';
      scene.style.setProperty('--diagram-hit',18/cam.scale+'px');
      output.textContent=Math.round(cam.scale*100)+'%';changed();
    }
    function zoom(value,px=port.clientWidth/2,py=port.clientHeight/2) {
      const s=Math.max(.001,Math.min(4,value)),ratio=s/cam.scale;
      cam.x=px-(px-cam.x)*ratio;cam.y=py-(py-cam.y)*ratio;cam.scale=s;cam.fitted=false;apply();
    }
    function fit() {
      const b=bounds();if (!b?.w || !b.h || !port.clientWidth) return;
      cam.scale=Math.min(1,(port.clientWidth-12)/b.w,(port.clientHeight-12)/b.h);
      cam.x=(port.clientWidth-b.w*cam.scale)/2;cam.y=(port.clientHeight-b.h*cam.scale)/2;cam.fitted=true;apply();
    }
    function center(box,preserveScale=false) {
      if (!box || !port.clientWidth) return;
      if (!preserveScale && cam.scale<.68) cam.scale=1;
      cam.x=port.clientWidth/2-(box.x+box.w/2)*cam.scale;
      cam.y=port.clientHeight/2-(box.y+box.h/2)*cam.scale;cam.fitted=false;apply();
    }
    // A pair shares a stable frame when both ends fit at the current scale.
    // Otherwise the selected end takes priority, without zooming out.
    function centerPair(first,second) {
      let box=first;
      if (first && second) {
        const x=Math.min(first.x,second.x),y=Math.min(first.y,second.y);
        const w=Math.max(first.x+first.w,second.x+second.w)-x,h=Math.max(first.y+first.h,second.y+second.h)-y;
        if (w*cam.scale<=port.clientWidth-12 && h*cam.scale<=port.clientHeight-12) box={x,y,w,h};
      }
      if (box && port.clientWidth) center(box,true);else apply();
    }
    function reset() {
      const [first,second]=focusTargets().filter(Boolean).map(target=>{
        if (!target.getBoundingClientRect) return target;
        const rect=target.getBoundingClientRect(),parent=scene.getBoundingClientRect();
        return {x:(rect.left-parent.left)/cam.scale,y:(rect.top-parent.top)/cam.scale,w:rect.width/cam.scale,h:rect.height/cam.scale};
      });
      Object.assign(cam,{x:0,y:0,scale:1,fitted:false});
      centerPair(first,second);
    }
    let drag;
    port.addEventListener('pointerdown',e=>{
      if (e.button!==0 || e.target.closest('button,a,summary,input,select,[data-edge],[data-tip]')) return;
      drag={id:e.pointerId,x:e.clientX,y:e.clientY};port.setPointerCapture(e.pointerId);
      port.classList.add('panning');port.focus({preventScroll:true});e.preventDefault();
    });
    const move=(x,y)=>{cam.x+=x;cam.y+=y;cam.fitted=false;apply();};
    port.addEventListener('pointermove',e=>{
      if (drag?.id!==e.pointerId) return;
      move(e.clientX-drag.x,e.clientY-drag.y);drag.x=e.clientX;drag.y=e.clientY;
    });
    const end=()=>{drag=undefined;port.classList.remove('panning');};
    for (const type of ['pointerup','pointercancel','lostpointercapture']) port.addEventListener(type,end);
    port.addEventListener('wheel',e=>{
      const unit=e.deltaMode===1?16:e.deltaMode===2?port.clientHeight:1;
      e.preventDefault();
      if (e.ctrlKey) {
        const rect=port.getBoundingClientRect();
        zoom(cam.scale*Math.exp(-e.deltaY*unit*.002),e.clientX-rect.left-port.clientLeft,e.clientY-rect.top-port.clientTop);
      } else if (e.shiftKey) move(-(Math.abs(e.deltaX)>Math.abs(e.deltaY)?e.deltaX:e.deltaY)*unit,0);
      else move(-e.deltaX*unit,-e.deltaY*unit);
    },{passive:false});
    port.addEventListener('keydown',e=>{
      const shifts={ArrowLeft:[48,0],ArrowRight:[-48,0],ArrowUp:[0,48],ArrowDown:[0,-48]};
      if (e.target!==port || e.altKey || !shifts[e.key]) return;
      e.preventDefault();move(...shifts[e.key]);
    });
    const locate = button(ThreadStudioUI.toolIcon('target'), reset, 'diagram-locate');
    locate.title = t('定位当前选择（100%）', 'Center current selection (100%)');
    locate.setAttribute('aria-label', locate.title);
    const controls=el('span','diagram-camera-tools',button('−',()=>zoom(cam.scale/1.2)),output,
      button('+',()=>zoom(cam.scale*1.2)),locate);
    controls.firstChild.setAttribute('aria-label',t('缩小','Zoom out'));controls.children[2].setAttribute('aria-label',t('放大','Zoom in'));
    port.title='';output.textContent='100%';
    new ResizeObserver(()=>{if (cam.fitted) fit();else if (!cam.onResize?.()) changed();}).observe(port);
    return Object.assign(cam,{controls,apply,center,centerPair,fit,reset,zoom});
  }
  function branch_label(branch,t) {
    switch (branch) {
      case 'true': return t('真','True');
      case 'false': return t('假','False');
      case 'body': return t('循环体','Loop body');
      case 'default': return 'default';
      default: return branch || '';
    }
  }

  // Expand inside the webview so the adjacent native source editor stays usable.
  function paneToggle(root,cam,t) {
    const expand=t('铺满分屏','Fill editor pane'),restore=t('还原画布','Restore canvas');
    const caption=document.createTextNode(expand);
    const toggle=ThreadStudioUI.button(ThreadStudioUI.toolIcon('screen-full'),()=>active?close(true):open(),'diagram-pane-toggle');
    toggle.append(caption);
    toggle.setAttribute('aria-pressed','false');
    let active=false,previousFit,parent;
    const background=[];
    const observer=new MutationObserver(()=>{
      if (!root.isConnected || root.closest('[hidden]') || root.parentElement!==parent) close(false);
    });
    function escape(event) {
      if (event.key!=='Escape' || event.defaultPrevented) return;
      event.preventDefault();close(true);
    }
    function open() {
      active=true;parent=root.parentElement;
      previousFit=cam.fitted && {x:cam.x,y:cam.y,scale:cam.scale};
      cam.fitted=false;
      for (let child=root;child;child=child.parentElement) {
        observer.observe(child,{attributes:true,attributeFilter:['hidden'],childList:true});
        if (child===document.body) break;
        for (const sibling of child.parentElement.children) {
          if (sibling!==child && !sibling.inert) {sibling.inert=true;background.push(sibling);}
        }
      }
      root.classList.add('diagram-pane-expanded');
      caption.data=restore;toggle.title=restore+' (Esc)';toggle.setAttribute('aria-pressed','true');
      document.addEventListener('keydown',escape);
    }
    function close(focus) {
      if (!active) return;
      active=false;observer.disconnect();document.removeEventListener('keydown',escape);
      for (const sibling of background.splice(0)) sibling.inert=false;
      cam.fitted=!!previousFit && cam.x===previousFit.x && cam.y===previousFit.y && cam.scale===previousFit.scale;
      root.classList.remove('diagram-pane-expanded');
      caption.data=expand;toggle.title=expand;toggle.setAttribute('aria-pressed','false');
      if (focus) toggle.focus({preventScroll:true});
    }
    toggle.title=expand;
    return toggle;
  }

  function guard_labels(site,t) {
    const rows=(site.guards || []).map(g=>({
      kind:g.kind,
      text:g.label+' · '+branch_label(g.branch,t)
    }));
    if (site.macros?.length) rows.push({kind:'macro',text:t('参数宏','Argument macro')+' · '+site.macros.join(', ')});
    return rows;
  }

  function guard_text(site,t) {
    return guard_labels(site,t).map(row=>row.text).join('\n');
  }

  function guard_badges(site,t) {
    const rows=guard_labels(site,t);
    if (!rows.length) return null;
    const {el}=ThreadStudioUI;
    return el('span','diagram-guards',...rows.map(row=>el('span','diagram-guard '+row.kind,row.text)));
  }
  return {layer,wire,portHeight,endpoints,hover,actions,camera,paneToggle,history,branch_label,guard_text,guard_badges};
})();
