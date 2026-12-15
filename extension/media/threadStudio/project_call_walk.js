'use strict';

/** Inspect calls from a comparison without saving or replacing its live side. */
globalThis.ZephyrCallWalk=(()=>{
  const {el}=ThreadStudioUI;
  const at=site=>'L'+site.line+':'+(site.column+1);
  const other=side=>side==='left'?'right':'left';

  class walk {
    constructor(pins,original,pin,display) {
      this.pins=pins;
      this.nav=pins.nav;
      this.t=pins.t;
      this.original=original;
      this.pin=pin;
      this.display=display;
    }

    routes() {
      const {nav,pins}=this;
      if (pins.entries.get(this.pin.key)!==this.pin) return;
      const left=nav.index.resolve(this.original.route,nav.states)?.path;
      const right=nav.index.resolve(this.pin.route,nav.states)?.path;
      if (left && right) return {left,right};
    }

    end(unavailable=false) {
      this.pins.walk=undefined;
      this.nav.render();
      if (unavailable) this.pins.notice(this.t('路径已失效','Path unavailable'));
      this.nav.root.querySelector('.call-saved')?.focus({preventScroll:true});
    }

    move(side,index) {
      const routes=this.routes();
      const path=routes?.[side];
      if (!path?.[index]?.via) return this.end(true);
      this.side=side;
      this.index=index;
      this.nav.go(path.slice(0,index),path[index].via);
    }

    // A breadcrumb can move up the same route. A manual detour must not
    // silently replace the route or its return point.
    ascend(path,site) {
      const steps=this.routes()?.[this.side];
      if (steps?.[path.length]?.via!==site || !site) return;
      if (path.every(({fn,via},i)=>fn===steps[i].fn && via===steps[i].via)) this.index=path.length;
    }

    back() {
      if (!this.routes()) return this.end(true);
      const {pins,nav,display,pin}=this;
      pins.open(this.original,()=>{
        if (!this.routes()) return this.end(true);
        nav.drawer='saved';
        nav.sources.query=display.query;
        pins.visibleRows=display.count;
        nav.render();
        const trigger=nav.buttons.get(pin.key)?.compare;
        if (!trigger || trigger.disabled) return;
        trigger.closest('.call-list').scrollTop=display.listScroll;
        pins.preview=ZephyrPathComparison.show(pins,pin,trigger);
        pins.highlight();
        pins.preview?.reveal(this.side,this.index,display);
      });
    }

    bar() {
      const {nav,t,side,index}=this;
      const routes=this.routes();
      const steps=routes && ZephyrCallPath.walk(routes.left,routes.right,side,index);
      if (!steps) {
        this.pins.walk=undefined;
        return el('small','call-warning',t('路径已失效','Path unavailable'));
      }
      const path=routes[side],{fn,via}=path[index];
      this.split=steps.alternate===undefined?undefined:{via,peer:routes[other(side)][steps.alternate].via};
      const title=(key,n)=>{
        const hop=routes[key][n];
        return routes[key][n-1].fn.name+' → '+hop.fn.name+' · '+hop.via.path+' · '+at(hop.via);
      };
      const bar=el('div','call-walk');
      bar.dataset.side=side;
      bar.setAttribute('role','group');
      bar.setAttribute('aria-label',t('沿调用路径走读','Call walkthrough'));
      const controls=el('div','call-walk-tools');
      const button=(text,action,kind)=>nav.action(text,action,'call-walk-'+kind);
      const move=(text,kind,key,n)=>{
        const action=button(text,()=>this.move(key,n),kind);
        action.disabled=n===undefined;
        if (!action.disabled) action.title=title(key,n);
        return action;
      };
      const origin=side==='left'?t('原路径','Original'):t('固定路径','Pinned');
      const point=move(at(via)+' → '+fn.name,'point',side,index);
      point.setAttribute('aria-label',t('定位到此调用','Locate this call')+' · '+point.title);
      bar.append(button('↩ '+t('返回对照','Back to comparison'),()=>this.back(),'return'),
        el('span','call-walk-count',origin+' '+index+'/'+(path.length-1)),point);
      controls.append(move(t('上一处','Previous call'),'prev',side,steps.previous),
        move(t('下一处','Next call'),'next',side,steps.next));
      if (steps.alternate!==undefined)
        controls.append(move(t('切换分支','Switch branch'),'switch',other(side),steps.alternate));
      const close=button('×',()=>this.end(),'close');
      close.title=t('结束走读','End walkthrough');
      close.setAttribute('aria-label',close.title);
      controls.append(close);
      bar.append(controls);
      return bar;
    }
  }

  function start(pins,pin,side,index,display) {
    const original=pins.capture();
    if (!original) return pins.nav.render();
    pins.walk=new walk(pins,original,pin,display);
    pins.walk.move(side,index);
  }

  return {start};
})();
