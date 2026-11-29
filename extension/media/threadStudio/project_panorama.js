'use strict';

globalThis.ZephyrProjectPanorama=(()=>{
  const {el,button}=ThreadStudioUI;
  const svg=(tag,attrs={})=>{
    const node=document.createElementNS('http://www.w3.org/2000/svg',tag);
    for (const [key,value] of Object.entries(attrs)) node.setAttribute(key,String(value));
    return node;
  };
  const width=214,gap=100,rowHeight=42,headHeight=42;
  const is_flow=kind=>!['call','ref'].includes(kind);

  class panorama {
    constructor({t,reveal,details}) {
      this.t=t;this.reveal=reveal;this.details=details;
      this.root=el('section','project-panorama');
      this.scene=el('div','pan-scene');this.viewport=el('div','pan-viewport',this.scene);
      this.viewport.tabIndex=0;this.viewport.setAttribute('aria-label',t('工程关系画布','Project relationship canvas'));
      this.overlay=el('input');this.overlay.type='checkbox';this.overlay.checked=true;
      this.overlay.onchange=()=>this.draw();
      this.zoomLabel=el('output');
      const fit=button(t('适合画布','Fit graph'),()=>this.fit());
      const locate=button(t('定位文件','Locate file'),()=>this.focus_file(this.uri,undefined,undefined,true));
      const scale=(label,factor)=>button(label,()=>this.zoom(this.scale*factor));
      this.caption=el('span','pan-caption');
      this.tools=el('div','pan-tools',el('label','',this.overlay,t('并发关系','Concurrency overlay')),this.caption,
        locate,scale('−',1/1.2),this.zoomLabel,scale('+',1.2),fit);
      this.info=el('section','pan-inspector');
      this.legend=el('span','pan-legend',el('span','call',t('调用','Call')),el('span','irq',t('中断','IRQ')),el('span','io',t('任务与传递','Task / transfer')),el('span','ref',t('待解析','Unresolved')));
      this.root.append(this.tools,this.viewport,el('div','pan-foot',this.legend,el('small','pan-hint',t('空白处拖动平移 · Ctrl + 滚轮缩放','Drag empty space to pan · Ctrl + wheel to zoom'))),this.info);
      this.x=20;this.y=20;this.scale=1;this.expanded=new Set();this.collapsed=new Set();
      this.gestures();
      new ResizeObserver(()=>{if (this.fitted && this.viewport.clientWidth) this.fit();}).observe(this.viewport);
    }
    gestures() {
      const port=this.viewport;
      port.addEventListener('pointerdown',e=>{
        if (e.button!==0 || e.target.closest('button,[data-edge]')) return;
        this.drag={id:e.pointerId,x:e.clientX,y:e.clientY};port.setPointerCapture(e.pointerId);
        port.classList.add('panning');e.preventDefault();
      });
      port.addEventListener('pointermove',e=>{
        if (this.drag?.id!==e.pointerId) return;
        this.x+=e.clientX-this.drag.x;this.y+=e.clientY-this.drag.y;
        Object.assign(this.drag,{x:e.clientX,y:e.clientY});this.fitted=false;this.transform();
      });
      const end=()=>{this.drag=undefined;port.classList.remove('panning');};
      port.addEventListener('lostpointercapture',end);
      port.addEventListener('pointerup',end);port.addEventListener('pointercancel',end);
      port.addEventListener('wheel',e=>{
        if (!e.ctrlKey) return;
        e.preventDefault();const box=port.getBoundingClientRect();
        const delta=e.deltaY*(e.deltaMode===1?16:e.deltaMode===2?port.clientHeight:1);
        this.zoom(this.scale*Math.exp(-delta*.002),e.clientX-box.left-port.clientLeft,e.clientY-box.top-port.clientTop);
      },{passive:false});
      port.addEventListener('keydown',e=>{
        if (e.target!==port) return;
        const moves={ArrowLeft:[48,0],ArrowRight:[-48,0],ArrowUp:[0,48],ArrowDown:[0,-48]};
        if (!moves[e.key]) return;
        e.preventDefault();this.fitted=false;this.x+=moves[e.key][0];this.y+=moves[e.key][1];this.transform();
      });
    }
    transform() {
      this.scene.style.transform='translate('+this.x+'px,'+this.y+'px) scale('+this.scale+')';
      this.zoomLabel.textContent=Math.round(this.scale*100)+'%';
    }
    zoom(value,cx=this.viewport.clientWidth/2,cy=this.viewport.clientHeight/2) {
      const next=Math.min(4,Math.max(.01,value)),ratio=next/this.scale;
      this.x=cx-(cx-this.x)*ratio;this.y=cy-(cy-this.y)*ratio;
      this.scale=next;this.fitted=false;this.transform();
    }
    fit() {
      if (!this.bounds || !this.viewport.clientWidth) return;
      const {clientWidth:w,clientHeight:h}=this.viewport;
      this.scale=Math.min(1,(w-28)/this.bounds.w,(h-28)/this.bounds.h);
      this.x=(w-this.bounds.w*this.scale)/2;this.y=(h-this.bounds.h*this.scale)/2;
      this.fitted=true;this.transform();
    }
    center(box) {
      this.needsCenter=!this.viewport.clientWidth;
      if (!box || this.needsCenter) return;
      if (this.scale<.65) this.scale=.9;
      this.x=this.viewport.clientWidth/2-(box.x+width/2)*this.scale;
      this.y=this.viewport.clientHeight/2-(box.y+box.h/2)*this.scale;
      this.fitted=false;this.transform();
    }
    update(model) {
      if (model.status!=='ready') {
        this.caption.textContent=this.t('索引尚未就绪','Index unavailable');
        this.scene.replaceChildren();this.info.replaceChildren();this.model=undefined;return;
      }
      const first=!this.model,old=this.data?.nodes.get(this.selected);
      this.model=model;this.data=ZephyrPanoramaModel(model,this.t);
      this.large=this.data.nodes.size>70;
      this.selected=undefined;
      if (old) this.selected=this.data.groups.get(old.file.uri)?.nodes.find(n=>n.kind===old.kind && n.name===old.name && n.row.line===old.row.line)?.key;
      this.draw();
      if (first) {
        const file=this.uri || model.functions.find(fn=>fn.name==='main')?.uri;
        if (file) this.focus_file(file,this.line,0,true);
        else this.fit();
        if (this.viewport.clientWidth/this.bounds.w>.7 && this.viewport.clientHeight/this.bounds.h>.7) this.fit();
      } else if (this.fitted) this.fit();
    }
    show_node(n) {return this.overlay.checked || ['fn','ref'].includes(n.kind);}
    open(uri) {return this.large?this.expanded.has(uri):!this.collapsed.has(uri);}
    expand(uri,yes) {
      if (this.large) yes?this.expanded.add(uri):this.expanded.delete(uri);
      else yes?this.collapsed.delete(uri):this.collapsed.add(uri);
    }
    focus_file(uri,line,column,force=false) {
      const changed=this.uri!==uri;
      this.uri=uri;this.line=line;
      if (!this.model) return;
      const group=this.data.groups.get(uri);
      if (!group) {this.mark();this.caption.textContent=this.t('当前文件无工程索引','Current file outside index');return;}
      const fn=group.nodes.find(n=>n.kind==='fn' && n.row.line<=line && line<=n.row.end);
      if (changed || force) {
        this.expand(uri,true);this.selected=fn?.key;this.draw();
        this.center(this.positions.get(fn?.key) || this.headers.get(uri));return;
      }
      const selected=this.data.nodes.get(this.selected);
      if (fn && fn.key!==this.selected && !(selected?.row.uri===uri && selected.row.line===line)) {
        this.selected=fn.key;this.mark();this.inspect();
        const box=this.positions.get(fn.key);
        if (box && (this.x+box.x*this.scale<0 || this.y+box.y*this.scale<0 ||
            this.x+(box.x+width)*this.scale>this.viewport.clientWidth || this.y+(box.y+box.h)*this.scale>this.viewport.clientHeight)) this.center(box);
      }
    }
    navigate(key) {
      const n=this.data.nodes.get(key);
      if (!n) return;
      this.selected=key;this.uri=n.file.uri;this.line=n.row.line;
      this.expand(this.uri,true);this.draw();this.center(this.positions.get(key));this.reveal(n.row);
    }
    card(cls,box,...children) {
      const card=el('button',cls,...children);
      card.type='button';card.style.left=box.x+'px';card.style.top=box.y+'px';
      card.style.width=width+'px';card.style.height=box.h+'px';
      this.scene.append(card);return card;
    }
    draw() {
      if (!this.model) return;
      this.positions=new Map();this.headers=new Map();this.scene.replaceChildren();
      this.wires=svg('svg',{class:'pan-wires','aria-hidden':'true'});
      const defs=svg('defs');
      for (const kind of ['call','ref','io','entry','irq','overlap','handle']) {
        const marker=svg('marker',{id:'pan-arrow-'+kind,viewBox:'0 0 10 10',refX:9,refY:5,markerWidth:6,markerHeight:6,orient:'auto'});
        marker.append(svg('path',{d:'M0 1 L9 5 L0 9 Z',class:'pan-tip '+kind}));defs.append(marker);
      }
      this.wires.append(defs);this.scene.append(this.wires);
      const groups=this.data.ordered;
      const aspect=(this.viewport.clientWidth || 750)/(this.viewport.clientHeight || 500);
      const estimatedHeight=groups.reduce((sum,g)=>sum+headHeight+45+(this.open(g.uri)?g.nodes.length*rowHeight:0),0);
      const columns=Math.min(groups.length || 1,Math.max(1,Math.round(Math.sqrt(aspect*estimatedHeight/(width+gap)))));
      const heights=Array(columns).fill(20);
      groups.forEach((group,i)=>{
        const col=i%columns,x=16+col*(width+gap),y=heights[col],box={x,y,h:headHeight};
        this.headers.set(group.uri,box);
        const rows=group.nodes.filter(n=>this.show_node(n)),opened=this.open(group.uri);
        const title=this.card('pan-file',box,el('span','',group.path),el('small','',String(rows.length)+(opened?' ▾':' ▸')));
        box.element=title;title.title=group.path;title.setAttribute('aria-expanded',String(opened));
        title.onclick=()=>{this.uri=group.uri;this.selected=undefined;this.expand(group.uri,!opened);this.draw();this.center(this.headers.get(group.uri));};
        let bottom=y+headHeight;
        for (const node of rows) {
          if (!opened) {this.positions.set(node.key,box);continue;}
          const pos={x,y:bottom,h:rowHeight-2};
          const tag={fn:'ƒ',ref:'↗',object:'⇄',task:'T',irq:'IRQ'}[node.kind];
          const row=this.card('pan-node '+node.kind,pos,el('b','pan-tag',tag),el('span','pan-text',el('strong','',node.name),el('small','',node.detail)));
          row.title=node.name+' · '+node.detail;row.onclick=()=>this.navigate(node.key);
          pos.element=row;this.positions.set(node.key,pos);bottom+=rowHeight;
        }
        heights[col]=bottom+45;
      });
      this.bounds={w:columns*(width+gap)-gap+72,h:Math.max(...heights)};
      this.wires.setAttribute('width',this.bounds.w);this.wires.setAttribute('height',this.bounds.h);
      this.draw_edges();this.mark();this.inspect();this.transform();
    }
    draw_edges() {
      const grouped=new Map();
      for (const edge of this.data.edges) {
        if (!this.overlay.checked && is_flow(edge.kind)) continue;
        const from=this.positions.get(edge.from),to=this.positions.get(edge.to);
        if (!from || !to || (from===to && edge.from!==edge.to)) continue;
        const key=[from.x,from.y,to.x,to.y,edge.kind].join('/');
        if (!grouped.has(key)) grouped.set(key,{from,to,edges:[]});
        grouped.get(key).edges.push(edge);
      }
      this.edge_nodes=[];
      for (const {from,to,edges} of grouped.values()) {
        const edge=edges[0],right=from.x<=to.x,same=from.x===to.x;
        const x=from.x+(right?width:0),end=to.x+(same || !right?width:0);
        const y=from.y+from.h*.63,ey=to.y+to.h*.38;
        const bend=(same?45:Math.min(100,Math.abs(x-end)*.45))*(right?1:-1);
        const d='M '+x+' '+y+' C '+(x+bend)+' '+y+' '+(end+(same?bend:-bend))+' '+ey+' '+end+' '+ey;
        const g=svg('g',{class:'pan-edge '+edge.kind,'data-edge':edge.kind});
        g.append(svg('path',{d,class:'ink','marker-end':'url(#pan-arrow-'+edge.kind+')'}),svg('path',{d,class:'hit'}));
        const hint=svg('title');hint.textContent=edge.detail+' · '+edge.row.path+' L'+edge.row.line;g.append(hint);
        g.onclick=()=>this.edge_info(edges);
        this.edge_nodes.push({g,edges});this.wires.append(g);
      }
    }
    mark() {
      for (const [uri,box] of this.headers) box.element.classList.toggle('focused',uri===this.uri);
      for (const [key,pos] of this.positions) if (pos.element.classList.contains('pan-node')) pos.element.classList.toggle('selected',key===this.selected);
      const route_pairs=new Set();
      if (this.overlay.checked && this.data.nodes.get(this.selected)?.kind==='irq') {
        for (const route of this.data.handoffs(this.selected)) for (let i=1;i<route.length;i++) {
          route_pairs.add(route[i-1]+'/'+route[i]);route_pairs.add(route[i]+'/'+route[i-1]);
        }
      }
      this.wires.classList.toggle('has-selection',this.selected!==undefined);
      for (const {g,edges} of this.edge_nodes) {
        const active=edges.some(edge=>this.selected!==undefined?edge.from===this.selected || edge.to===this.selected:
          [edge.from,edge.to].some(key=>this.data.nodes.get(key)?.file.uri===this.uri));
        g.classList.toggle('active',active || edges.some(e=>route_pairs.has(e.from+'/'+e.to)));
      }
      this.caption.textContent=this.t('文件 ','Files ')+this.data.groups.size+' · '+this.t('函数 ','Functions ')+this.model.functions.length;
    }
    edge_info(edges) {
      this.info.replaceChildren();
      for (const edge of edges) {
        const a=this.data.nodes.get(edge.from),b=this.data.nodes.get(edge.to);
        const site=button(edge.row.path+' L'+edge.row.line,()=>this.reveal(edge.row));
        this.info.append(el('div','pan-link',button(a.name,()=>this.navigate(a.key)),el('span','','→ '+edge.detail+' →'),
          button(b.name,()=>this.navigate(b.key)),site));
      }
    }
    inspect() {
      this.info.replaceChildren();
      const n=this.data.nodes.get(this.selected);
      if (!n) {
        const group=this.data.groups.get(this.uri),doc=group?.document;
        if (!doc) return;
        this.info.append(el('div','pan-selection',el('strong','',doc.path),button(this.t('打开文件','Open file'),()=>this.reveal(doc))));
        for (const [uris,label] of [[doc.includes,this.t('包含','Includes')],[group.includedBy,this.t('被包含于','Included by')]]) {
          if (!uris?.length) continue;
          const row=el('div','pan-link',el('small','',label));
          for (const uri of uris) {
            const linked=this.data.groups.get(uri).document;
            row.append(button(linked.path,()=>{this.focus_file(uri,1,0,true);this.reveal(linked);}));
          }
          this.info.append(row);
        }
        return;
      }
      const heading=el('div','pan-selection',el('strong','',n.name),el('small','',n.row.path+' · L'+n.row.line));
      if (n.kind==='fn') heading.append(button(this.t('查看函数调用','Inspect function'),()=>this.details(n.row)));
      this.info.append(heading);
      if (n.kind==='irq' && this.overlay.checked) {
        const routes=this.data.handoffs(n.key);
        if (routes.length) this.info.append(el('strong','',this.t('中断移交路径','Interrupt handoff paths')));
        for (const route of routes) {
          const line=el('div','pan-route');
          for (const key of route) {
            const node=this.data.nodes.get(key);
            if (line.childNodes.length) line.append(el('span','','›'));
            line.append(button(node.name,()=>this.navigate(key)));
          }
          this.info.append(line);
        }
      }
      const links=this.data.edges.filter(e=>(this.overlay.checked || !is_flow(e.kind)) && (e.from===n.key || e.to===n.key));
      for (const link of links) {
        const incoming=link.to===n.key,peer=this.data.nodes.get(incoming?link.from:link.to);
        this.info.append(el('div','pan-link',el('span','',incoming?'←':'→'),button(peer.name,()=>this.navigate(peer.key)),
          el('small','',link.detail),button('L'+link.row.line,()=>this.reveal(link.row))));
      }
    }
  }
  return {mount:options=>new panorama(options)};
})();
