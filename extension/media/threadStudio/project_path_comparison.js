'use strict';

/** Compare the two chosen routes without searching the project or moving either editor. */
globalThis.ZephyrPathComparison=(()=>{
  const {el}=ThreadStudioUI;
  const at=row=>'L'+row.line+':'+(row.column+1);
  const file=row=>row.path.split(/[\\/]/).at(-1);
  const location=row=>row.path+' · '+at(row);

  function show(pins,pin,trigger) {
    const {nav,t}=pins;
    const list=trigger.closest('.call-list'),scroll=list.scrollTop;
    const panel=el('section','call-list call-diff-view');
    const chains=[];
    const body=el('div','call-diff-body'),summary=el('span','call-diff-summary');
    const back=nav.action(t('返回列表','Back to list'),()=>{
      pins.preview=undefined;
      panel.replaceWith(list);
      pins.highlight();
      list.scrollTop=scroll;
      (trigger.disabled?nav.root.querySelector('.call-pin'):trigger).focus({preventScroll:true});
    },'call-diff-back');
    const restore=nav.action(t('恢复此位置','Restore position'),()=>pins.open(pin),'call-diff-open');
    panel.append(el('div','call-summary',back,summary,restore),body);
    list.replaceWith(panel);
    back.focus({preventScroll:true});

    function resolve(route) {
      return nav.index.resolve(route,nav.states)?.path;
    }

    // The source belongs to the caller. Keep the prefix from the clicked
    // side, including every chosen column when returning up another level.
    function hop(side,index,joins,sharedRight) {
      const {fn,via}=side.path[index];
      if (!via) return joins?el('small','call-diff-stop',t('从这里开始','Starts here')):
        el('div','call-diff-root',el('strong','',fn.name),el('small','',location(fn)));
      const button=nav.action('',()=>{
        const started=ZephyrCallWalk.start(pins,pin,side.key,index,{
          query:nav.sources.query,count:nav.buttons.size,listScroll:scroll,scroll:panel.scrollTop,
          expanded:chains.map(chain=>chain.more.open)
        });
        if (!started) nav.render();
      },'call-diff-hop');
      button.dataset.site=via.id;
      button.dataset[side.key]=index;
      if (sharedRight!==undefined) button.dataset.right=sharedRight;
      const guards=ZephyrProjectDiagram.guard_text(via,t);
      const title=location(via)+' → '+nav.view.label(fn);
      button.title=[title,guards].filter(Boolean).join('\n');
      nav.annotate(button,via);
      button.setAttribute('aria-label',t('定位调用','Go to call')+' · '+button.title);
      button.append(el('span','call-diff-site',file(via)+' '+at(via)));
      if (!joins) button.append(el('strong','','→ '+fn.name));
      if (guards) button.append(el('small','call-diff-condition',guards));
      return button;
    }

    function lane(side,range,joins,detail) {
      const heading=el('span','call-diff-tag',side.label);
      const column=el('div','call-diff-lane',heading);
      if (range) {
        const [start,end]=range;
        const calls=end-Math.max(1,start);
        if (calls>0) heading.append(el('span','call-diff-distance',joins && calls===1?t('直达','Direct'):
          t(calls+' 次调用',calls+(calls===1?' call':' calls'))));
        if (start===end) column.append(el('small','call-diff-stop',t('到此为止','Ends here')));
        for (let i=start;i<end;i++) column.append(hop(side,i,joins && i===end-1));
      }
      if (detail) column.append(el('span','call-diff-point',side.detail));
      return column;
    }

    function shared(side,rows,i) {
      const step=rows[i].left,fn=side.path[step].fn;
      const joins=rows[i-1]?.shared===false,splits=rows[i+1]?.shared===false;
      const label=joins && splits?t('汇合后分开','Join and split'):joins?t('汇合','Join'):
        splits?t('分开','Split'):t('共同','Shared');
      const node=el('div','call-diff-node',el('span','call-diff-tag',label));
      if (rows[i-1]?.shared) node.append(hop(side,step,false,rows[i].right));
      else node.append(el('strong','',fn.name),el('small','',location(fn)));
      return node;
    }

    function draw(left,right) {
      const rows=ZephyrCallPath.align(left.path,right.path);
      chains.length=0;
      const count=rows.filter(row=>!row.shared).length;
      summary.textContent=count?t(count+' 段路径不同',count+(count===1?' different segment':' different segments')):
        t('相同路径','Same path');
      const lanes=(row,joins,detail)=>el('div','call-diff-lanes',
        lane(left,row?.left,joins,detail),lane(right,row?.right,joins,detail));
      for (let i=0;i<rows.length;i++) {
        const row=rows[i];
        if (!row.shared) {
          body.append(lanes(row,!!rows[i+1],!rows[i+1]));
          continue;
        }
        body.append(shared(left,rows,i));
        // Keep the split and join visible even with a long common chain.
        let last=i;
        while (rows[last+1]?.shared) last++;
        if (last-i>=3) {
          const n=last-i-1;
          const more=el('details','call-diff-more',el('summary','',t('展开 '+n+' 处共同调用','Show '+n+' shared calls')));
          const start=i+1;
          const populate=()=>{
            if (more.open && more.childElementCount===1)
              for (let k=start;k<last;k++) more.append(shared(left,rows,k));
          };
          const contains=(side,index)=>rows[start][side]<=index && index<=rows[last-1][side];
          chains.push({more,populate,contains});
          more.addEventListener('toggle',populate);
          body.append(more);
          i=last-1;
        }
      }
      if (rows.at(-1).shared && (left.route.selected!==right.route.selected ||
        JSON.stringify(left.position)!==JSON.stringify(right.position))) body.append(lanes(null,false,true));
    }

    function reveal(side,index,display) {
      for (const [i,{more,populate,contains}] of chains.entries()) {
        if (display.expanded[i] || contains(side,index)) {
          more.open=true;
          populate();
        }
      }
      panel.scrollTop=display.scroll;
      const step=panel.querySelector('.call-diff-hop[data-'+side+'="'+index+'"]');
      if (!step) return;
      step.setAttribute('aria-current','step');
      const box=step.getBoundingClientRect(),bottom=panel.getBoundingClientRect().bottom;
      const top=panel.querySelector('.call-summary').getBoundingClientRect().bottom;
      if (box.top<top || box.bottom>bottom) panel.scrollTop+=box.top-top;
      step.focus({preventScroll:true});
    }

    let previous;
    function update(current) {
      const left=current && resolve(current.route),right=resolve(pin.route);
      if (!left || !right) return back.click();
      if (previous===current.key) return;
      previous=current.key;
      body.replaceChildren();
      draw({key:'left',path:left,route:current.route,position:current.position,label:t('当前','Current'),detail:pins.describe(current)},
        {key:'right',path:right,route:pin.route,position:pin.position,label:t('已固定','Pinned'),detail:pin.detail});
    }
    return {update,reveal};
  }

  return {show};
})();
