'use strict';

globalThis.ZephyrClassDiagram = (() => {
  const {el,button,select}=ThreadStudioUI;
  const ns='http://www.w3.org/2000/svg';
  const perPage=4;
  const wiresPerPage=6;
  const stackedPitch=7; // Keep each track's centre outside the next 11px hit stroke.
  const compactMembers=5;
  const autoExpandLimit=96;
  const memberPageSize=12;
  const regularMemberStart=index=>Math.floor(index/memberPageSize)*memberPageSize;
  const historyLimit=32;
  const resultPage=10;
  const adjacentCacheSize=6;
  const adjacentCacheRows=2048;

  function svg(tag,attrs) {
    const item=document.createElementNS(ns,tag);
    for (const [key,value] of Object.entries(attrs)) item.setAttribute(key,String(value));
    return item;
  }

  // Both ends share an edge identity. Preserve declaration order in both directions.
  function indexDiagram(diagram) {
    const nodes=new Map(),groups=new Map(),names=new Set(),duplicates=new Set();
    for (const node of diagram.nodes) {
      nodes.set(node.id,node);
      groups.set(node.id,new Map());
      if (names.has(node.name)) duplicates.add(node.name);
      names.add(node.name);
    }
    const append=(id,other,relation)=>{
      const neighbors=groups.get(id);
      if (!neighbors.has(other)) neighbors.set(other,[]);
      neighbors.get(other).push(relation);
    };
    diagram.edges.forEach((edge,index)=>{
      const {from,to}=edge;
      if (!nodes.has(from) || !nodes.has(to)) return;
      const relation={edge,index};
      append(from,to,relation);
      if (from!==to) append(to,from,relation);
    });
    let initial,largest=-1;
    for (const [id,neighbors] of groups) {
      const entries=[...neighbors];
      const total=entries.reduce((n,[,links])=>n+links.length,0);
      if (total>largest) {initial=id;largest=total;}
      groups.set(id,entries);
    }
    const labels=new Map(diagram.nodes.map(n=>[n.id,duplicates.has(n.name)?
      n.name+' · '+(n.file?n.file.split('/').pop()+' ':'')+'L'+n.line:n.name]));
    return {nodes,groups,labels,initial,plans:new Map()};
  }

  // Keep the semantic pairs intact for shortest paths. A single pair can
  // represent thousands of fields, so bound the wire count as well as the
  // number of cards. All navigation uses the same source-ordered page plan.
  function relationshipPlan(index,focus) {
    if (index.plans.has(focus)) return index.plans.get(focus);
    const pages=[],first=new Map();
    let page;
    for (const [other,links] of index.groups.get(focus)) {
      if (links.length>compactMembers) {
        first.set(other,pages.length);
        for (let start=0;start<links.length;start+=compactMembers) {
          const batch=links.slice(start,start+compactMembers);
          const slice={groups:[[other,batch]],count:batch.length,start,total:links.length};
          // A single declaration can straddle a batch boundary. Cache only
          // its immediate neighbours; source line equality is insufficient.
          const key=fieldKey(batch[0].edge);
          if (start && key && key===fieldKey(links[start-1].edge)) {
            slice.before=links[start-1];
            pages.at(-1).after=batch[0];
          }
          pages.push(slice);
        }
        page=undefined;
      } else {
        if (!page || page.groups.length===perPage || page.count+links.length>wiresPerPage) {
          page={groups:[],count:0};
          pages.push(page);
        }
        first.set(other,pages.length-1);
        page.groups.push([other,links]);
        page.count+=links.length;
      }
    }
    const plan={pages,first};
    index.plans.set(focus,plan);
    return plan;
  }

  function relationshipPages(index,focus) {
    return relationshipPlan(index,focus).pages;
  }

  // The pair's batches have the same order at both ends. Only the number
  // of preceding groups changes when reading from the referenced type.
  function peerPage(index,from,to,page) {
    return relationshipPlan(index,to).first.get(from)+(page-relationshipPlan(index,from).first.get(to));
  }

  function eachRelationship(index,focus,visit) {
    relationshipPages(index,focus).forEach(({groups},page)=>{
      for (const [target,links] of groups) {
        for (const link of links) visit(link,page,target);
      }
    });
  }

  function marker(id,kind,ink,paper) {
    const start=kind==='composition';
    const shape=svg('marker',{id,viewBox:'0 0 14 12',refX:start?0:13,refY:6,markerWidth:13,markerHeight:11,
      orient:'auto',markerUnits:'userSpaceOnUse'});
    const paths={composition:'M0 6 6 1 13 6 6 11Z',association:'M4 1 13 6 4 11',inheritance:'M1 1 13 6 1 11Z'};
    shape.append(svg('path',{d:paths[kind],fill:start?ink:kind==='inheritance'?paper:'none',stroke:ink,'stroke-width':1.3}));
    return shape;
  }

  // A type can be read from either end. Breadth-first traversal over groups
  // counts a pair only once and keeps all its declarations in source order.
  function pathsFrom(index,source) {
    if (index.paths?.source===source) return index.paths.tree;
    const tree=new Map([[source,{depth:0}]]),queue=[source];
    for (const from of queue) {
      const depth=tree.get(from).depth+1;
      for (const [to,links] of index.groups.get(from)) {
        if (tree.has(to)) continue;
        tree.set(to,{from,to,links,depth});queue.push(to);
      }
    }
    index.paths={source,tree};
    return tree;
  }

  function pathTo(tree,to) {
    const steps=[];
    for (let step=tree.get(to);step?.depth;step=tree.get(step.from)) steps.push(step);
    return steps.reverse();
  }

  function decoded(value) {
    try {return decodeURIComponent(value);} catch {return value;}
  }

  function fileName(uri) {
    return decoded((uri || '').split(/[\\/]/).pop());
  }

  // Columns in an editor location are one-based. Keep the suffix out of the
  // free-text index so a search for "1" still narrows tx1 and tx10 as before.
  function columnSuffix(row) {
    const {column}=row.edge || row;
    return Number.isInteger(column) && column>=0?':'+(column+1):'';
  }

  function containsColumn(row,column) {
    const {column:start,label}=row.edge || row;
    return label && Number.isInteger(start) && start>=0 && column>=start && column<start+label.length;
  }

  function sourcePoint(word) {
    const point=/^(?:(.+):)?l?(\d+):(\d+)$/.exec(word);
    if (!point) return;
    const path=value=>decoded(value || '').replace(/\\/g,'/').toLowerCase();
    const file=path(point[1]),line=Number(point[2]),column=Number(point[3])-1;
    return {line,matches:row=>{
      if (line!==row.line || !containsColumn(row,column)) return false;
      if (!file) return true;
      const source=path(row.file);
      return source===file || source.endsWith('/'+file) || source==='file://'+file;
    }};
  }

  // Build only on first use. A field and its resolved link share a result,
  // but two declarators on the same line must still lead to different wires.
  function findRows({index,uri,terms,t},owner) {
    if (!owner && index.rows) return index.rows;
    const rows=[];
    index.byEdge??=[];
    index.memberLists??=new Map();
    for (const node of owner?[owner]:index.nodes.values()) {
      const cached=index.memberLists.get(node.id);
      if (cached) {
        for (const row of cached.all) rows.push(row);
        continue;
      }
      const first=rows.length;
      const focus=node.id,file=node.file || uri || '',source=fileName(file);
      const add=(item,row)=>{
        const {line}=item;
        const name=row.name ?? item.name;
        const location=(source?source+'\u00a0·\u00a0':'')+'L'+line+(row.line && row.line!==line?'–'+row.line:'');
        const detail=[row.detail,item.conditional || row.conditional?t('条件','Conditional'):'',location].filter(Boolean).join(' · ');
        const text=(name+' '+detail+' '+node.name).toLowerCase();
        const entry={...row,focus,file,name,line:row.line ?? line,start:line,detail,text};
        if (row.kind==='relations') index.byEdge[row.edgeIndex]=entry;
        rows.push(entry);
      };
      add(node,{kind:'types',key:'type:'+focus,detail:node.kind});
      const members=(node.members || []).map((item,member)=>({item,member,links:[]}));
      const other=[];
      eachRelationship(index,focus,({edge,index:edgeIndex},page,target)=>{
        if (edge.from!==focus) return;
        const field=members[edge.member];
        const owner=node.name+(field?'.'+edge.label:'');
        const link={kind:'relations',edgeIndex,key:'edge:'+edgeIndex,page,label:edge.label,line:edge.line,column:edge.column,conditional:edge.conditional,
          detail:owner+' → '+index.nodes.get(target).name+' · '+terms[edge.kind]};
        if (field) field.links.push(link);
        else other.push({item:{...edge,name:edge.label || index.nodes.get(target).name},link});
      });
      for (const {item,member,links} of members) {
        if (!links.length) add(item,{kind:'members',member,key:focus+':member:'+member,detail:node.name});
        for (const link of links) add(item,{...link,member,name:links.length>1?link.label:item.name});
      }
      for (const {item,link} of other) add(item,link);
      // A grouped declaration can own several wires. Index by declaration
      // number, keeping its full range of choices in source order.
      if (members.length>autoExpandLimit) {
        const all=rows.slice(first),entries=all.filter(row=>row.member!==undefined);
        const offsets=[];
        entries.forEach((row,i)=>{offsets[row.member]??=i;});
        offsets.push(entries.length);
        const links=entries.filter(row=>row.kind==='relations');
        index.memberLists.set(node.id,{node,all,entries,offsets,links});
      }
    }
    if (!owner) index.rows=rows;
    return rows;
  }

  // Member results keep declaration order. Locate a field without building
  // another lookup table for each search stored in the reading history.
  function firstMember(rows,member) {
    let lo=0,hi=rows.length;
    while (lo<hi) {
      const mid=(lo+hi)>>>1;
      if (rows[mid].member<member) lo=mid+1;
      else hi=mid;
    }
    return lo;
  }

  // The search list already pairs a declaration with its wire and page. Keep
  // references to those rows, including both ends of multiline declarations.
  function sourceIndex(view) {
    const files=new Map();
    for (const row of findRows(view)) {
      if (!files.has(row.file)) files.set(row.file,new Map());
      const lines=files.get(row.file);
      const add=line=>{
        if (!lines.has(line)) lines.set(line,[]);
        lines.get(line).push(row);
      };
      add(row.start);
      if (row.start!==row.line) add(row.line);
    }
    return files;
  }

  // The source index also contains the first line of multiline declarations.
  // Only the declarator's physical line has a usable UTF-16 column. Keep the
  // original candidate order and sort a small separate index on first use.
  const columnFields=new WeakMap();
  function fieldAtColumn(rows,line,column) {
    if (!Number.isInteger(column) || column<0 || !rows?.length) return;
    let fields=columnFields.get(rows);
    if (!fields) {
      fields=rows.filter(row=>row.line===line && row.member!==undefined && row.label && Number.isInteger(row.column))
        .sort((a,b)=>a.column-b.column);
      columnFields.set(rows,fields);
    }
    let lo=0,hi=fields.length;
    while (lo<hi) {
      const mid=(lo+hi)>>>1;
      if (fields[mid].column<=column) lo=mid+1;
      else hi=mid;
    }
    const hit=fields[lo-1];
    if (hit && containsColumn(hit,column) && fields[lo-2]?.column!==hit.column) return hit;
  }

  // Format only the locations in the bounded history. Opening the menu should
  // never build the diagram-wide member or source index.
  function historyDetail(view,state) {
    const {index,t}=view;
    const {focus,selected='',path,memberMatch}=state;
    const node=index.nodes.get(focus);
    const edge=selected.startsWith('edge:')?view.diagram.edges[Number(selected.slice(5))]:undefined;
    const field=selected.match(/^(.*):member:(\d+)$/);
    const id=edge?.from ?? field?.[1] ?? (selected.startsWith('type:')?selected.slice(5):focus);
    const owner=index.nodes.get(id) || node;
    const number=edge?.member ?? (field?Number(field[2]):undefined);
    const member=owner.members?.[number];
    const line=edge?.line ?? member?.line ?? owner.line;
    const info=[];
    if (path) info.push(t('路径','Path')+' '+(path.step+1)+' / '+path.steps.length);
    if (memberMatch?.rows.length>1) info.push(t('匹配','Match')+' '+(memberMatch.at+1)+' / '+memberMatch.rows.length);
    const walk=state.adjacentFilter;
    if (walk?.total>1) info.push((walk.declaration?t('同声明字段','Fields'):t('关系','Links'))+' '+(walk.at+1)+' / '+walk.total);
    if (member) info.push('#'+(number+1));
    if (edge) info.push(owner.name+(edge.label?'.'+edge.label:'')+' → '+index.labels.get(edge.to));
    else if (member) info.push((owner===node?'':owner.name+' · ')+member.name);
    else if (owner!==node) info.push(owner.name);
    if (state.page) info.push(t('关系组','Group')+' '+(state.page+1));
    const file=owner.file || view.uri;
    info.push(fileName(file),'L'+line);
    return {detail:info.filter(Boolean).join(' · '),line,number,file,edge};
  }

  function showHistory(view) {
    const {t,back,forward}=view;
    const entries=[...back,view,...forward.slice().reverse()];
    const title=t('类图阅读记录','Diagram history');
    const position=back.length;
    const dismiss=()=>view.closeHistory();
    const close=button(t('关闭','Close'),dismiss);
    const header=el('div','uml-find-bar',el('strong','',title+' · '+(position+1)+' / '+entries.length),close);
    const search=el('input',''),list=el('div','uml-find-results');
    search.type='search';
    search.placeholder=t('类型、字段、文件或 L42:7','Type, field, file or L42:7');
    search.setAttribute('aria-label',search.placeholder);
    const dialog=el('dialog','uml-finder uml-history-dialog',header,search,list);
    dialog.setAttribute('aria-label',title);
    const rows=entries.map((item,i)=>{
      const name=view.index.labels.get(item.focus);
      const row=historyDetail(view,item);
      const entry=button(el('span','',name),()=>{
        if (!dialog.open) return;
        dismiss();
        if (i!==position) view.revisit(i<position?back:forward,Math.abs(i-position));
      });
      entry.append(el('small','',row.detail+columnSuffix(row)));
      entry.dataset.historyStep=String(i-position);
      if (i===position) entry.setAttribute('aria-current','location');
      return {...row,entry,key:(name+' '+row.detail).toLowerCase()};
    });
    const empty=el('small','',t('没有匹配项','No matches'));
    list.append(...rows.map(row=>row.entry));
    search.oninput=()=>{
      const tests=(search.value.toLowerCase().match(/\S+/g) || []).map(word=>{
        if (/^l\d+$/.test(word)) return row=>row.line===Number(word.slice(1));
        if (/^#\d+$/.test(word)) return row=>row.number===Number(word.slice(1))-1;
        return sourcePoint(word)?.matches || (row=>row.key.includes(word));
      });
      const matches=rows.filter(row=>tests.every(test=>test(row)));
      list.replaceChildren(...(matches.length?matches.map(row=>row.entry):[empty]));
      list.scrollTop=0;
    };
    search.onkeydown=event=>{
      if (event.isComposing) return;
      const first=list.querySelector('button');
      if (event.key==='Enter') first?.click();
      if (event.key==='ArrowDown' && first) {event.preventDefault();first.focus();}
    };
    dialog.addEventListener('cancel',dismiss,{once:true});
    view.historyDialog=dialog;
    view.root.append(dialog);
    dialog.showModal();search.focus();
    rows[position].entry.scrollIntoView({block:'center'});
  }

  // A reverse reference belongs to the neighboring type. Index its field
  // directly from the edge instead of walking every declaration in that type.
  function adjacentRows({focus,index,uri,terms,t}) {
    const cache=index.adjacent??=new Map();
    if (cache.has(focus)) {
      const saved=cache.get(focus);
      cache.delete(focus);cache.set(focus,saved);
      return saved;
    }
    const entries=[],counts={incoming:0,outgoing:0,self:0};
    eachRelationship(index,focus,({edge,index:id},page,peer)=>{
      const owner=index.nodes.get(edge.from);
      const member=owner.members?.[edge.member];
      const file=owner.file || uri,line=edge.line ?? member?.line ?? owner.line;
      const kind=edge.from===edge.to?'self':edge.from===focus?'outgoing':'incoming';
      const name=index.labels.get(edge.from)+(edge.label?'.'+edge.label:'')+' → '+index.labels.get(edge.to);
      // Only an explicit #group filter follows the local page number.
      const evidence=[terms[edge.kind],edge.conditional?t('条件','Conditional'):'',
        fileName(file),'L'+line].filter(Boolean).join(' · ');
      const detail='#'+(page+1)+' · '+evidence;
      const text=[name,evidence,member?.name,fileName(index.nodes.get(edge.to).file)].join(' ').toLowerCase();
      entries.push({focus,peer,page,kind,key:'edge:'+id,edge,name,detail,file,line,start:member?.line,text});
      counts[kind]++;
    });
    const result={focus,entries,counts};
    if (entries.length<=adjacentCacheRows) {
      cache.set(focus,result);
      let total=0;
      for (const item of cache.values()) total+=item.entries.length;
      while (cache.size>adjacentCacheSize || total>adjacentCacheRows) {
        const oldest=cache.keys().next().value;
        total-=cache.get(oldest).entries.length;
        cache.delete(oldest);
      }
    }
    return result;
  }

  // Inline jumps and the field picker share only the connected batches.
  // Keep page numbers local to the current end. Do not format search rows
  // or inspect unrelated declarations just to paint a card.
  function declarationLinks({index,focus,page},key) {
    const plan=relationshipPlan(index,focus),{pages}=plan;
    const cached=plan.declarations?.get(key);
    if (cached && page>=cached.first && page<=cached.last) return cached;
    while (page>0 && fieldKey(pages[page].before?.edge)===key) page--;
    const first=page,links=[];
    for (;;page++) {
      const batch=pages[page];
      for (const [,group] of batch.groups) {
        for (const link of group) {
          if (fieldKey(link.edge)===key) links.push({edge:link.edge,index:link.index,page});
        }
      }
      if (fieldKey(batch.after?.edge)!==key) break;
    }
    const scope={first,last:page,links};
    (plan.declarations??=new Map()).set(key,scope);
    return scope;
  }

  function declarationRows({index,focus,page,uri},key) {
    // Keep just the two directions of this declaration. Their page numbers
    // can differ, but returning to the other end needs no new index.
    for (const cached of [index.declaration,index.peerDeclaration]) {
      if (cached?.focus===focus && cached.declaration===key && page>=cached.first && page<=cached.last) return cached;
    }
    const {first,last,links}=declarationLinks({index,focus,page},key);
    const entries=links.map(({edge,index:id,page})=>{
      const owner=index.nodes.get(edge.from),file=owner.file || uri;
      const start=owner.members[edge.member].line,line=edge.line ?? start ?? owner.line;
      const name=edge.label || index.labels.get(edge.to);
      // Only an explicit #group filter should depend on the reading side.
      const source=[index.labels.get(edge.to),fileName(file),'L'+line].filter(Boolean).join(' · ');
      const detail='#'+(page+1)+' · '+source;
      return {focus,page,key:'edge:'+id,edge,declaration:key,name,detail,file,line,start,text:(name+' '+source).toLowerCase()};
    });
    index.peerDeclaration=index.declaration?.declaration===key?index.declaration:undefined;
    return index.declaration={focus,declaration:key,first,last,entries,counts:{}};
  }

  function matchedRows(entries,kind,query,{members,route,adjacent,linked,view}) {
    let candidates=linked?members.links:entries;
    const words=(query.toLowerCase().match(/\S+/g) || []).map(word=>{
      if (adjacent && /^#\d+$/.test(word)) {
        const group=Number(word.slice(1))-1;
        return row=>row.page===group;
      }
      if (members && /^#\d+$/.test(word)) {
        const member=Number(word.slice(1))-1,offsets=members.offsets;
        candidates=offsets[member+1]===undefined?[]:entries.slice(offsets[member],offsets[member+1]);
        return row=>row.member===member && (!linked || row.kind==='relations');
      }
      if (route && /^#\d+$/.test(word)) {
        const step=Number(word.slice(1))-1;
        return row=>route.choices.get(row.edgeIndex)===step;
      }
      if (/^l\d+$/.test(word)) {
        const line=Number(word.slice(1));
        return row=>line===row.start || line===row.line;
      }
      const point=sourcePoint(word);
      if (point) {
        // Reuse editor navigation's line index for diagram-wide queries.
        // Local lists and path searches must stay inside their own scope.
        if (entries===view?.index.rows) {
          view.index.lines??=sourceIndex(view);
          candidates=[];
          for (const lines of view.index.lines.values()) {
            const rows=lines.get(point.line);
            if (rows) for (const row of rows) candidates.push(row);
          }
        }
        return point.matches;
      }
      return row=>row.text.includes(word);
    });
    return kind==='all' && !words.length?candidates:candidates.filter(row=>
      (kind==='all' || row.kind===kind || (kind==='members' && row.member!==undefined)) && words.every(test=>test(row)));
  }

  function directionLabels(t) {
    return {incoming:t('传入','Incoming'),outgoing:t('传出','Outgoing'),self:t('自身','Self')};
  }

  // The same peer can span many wire pages and both directions. Keep row
  // references by identity, not by display name or by the first wire's page.
  const peerLists=new WeakMap();
  function peersOf(entries) {
    if (peerLists.has(entries)) return peerLists.get(entries);
    const byId=new Map();
    for (const row of entries) {
      if (!byId.has(row.peer)) byId.set(row.peer,{peer:row.peer,entries:[],counts:{incoming:0,outgoing:0,self:0}});
      const group=byId.get(row.peer);
      group.entries.push(row);
      group.counts[row.kind]++;
    }
    const list={byId,groups:[...byId.values()]};
    peerLists.set(entries,list);
    return list;
  }

  function peerScope(adjacent,peer) {
    return peer===undefined?adjacent:peersOf(adjacent.entries).byId.get(peer);
  }

  // Field results are already in path order. Only the current path's picker
  // owns this index. Keep the selected field dynamic as the editor moves.
  function pathSteps(view,route,rows) {
    route.summaries??=new WeakMap();
    if (route.summaries.has(rows)) return route.summaries.get(rows);
    const groups=[];
    for (const row of rows) {
      const step=route.choices.get(row.edgeIndex);
      if (groups.at(-1)?.step!==step) groups.push({step,first:row,forward:0,reverse:0});
      const group=groups.at(-1);
      // Most steps have just one field. Index only the alternatives.
      if (group.first!==row) (group.fields??=new Map()).set(row.edgeIndex,row);
      if (view.diagram.edges[row.edgeIndex].from===view.path.steps[step].from) group.forward++;
      else group.reverse++;
    }
    route.summaries.set(rows,groups);
    return groups;
  }

  function stepSummary(view,group) {
    const {from,to}=view.path.steps[group.step];
    const {forward,reverse}=group;
    const arrow=forward && reverse?' ↔ ':forward?' → ':' ← ';
    const left=view.index.labels.get(from),right=view.index.labels.get(to);
    const counts=[forward && '→ '+forward,reverse && '← '+reverse].filter(Boolean).join('  ');
    const detail=[forward && left+' → '+right+' · '+forward,reverse && right+' → '+left+' · '+reverse];
    return {pair:left+arrow+right,counts,detail:detail.filter(Boolean).join('  /  ')};
  }

  function finder(view,{route,members,adjacent}={}) {
    const {t,index}=view;
    const local=members || adjacent;
    const entries=route?Array.from(route.choices.keys(),id=>index.byEdge[id]):local?.entries || findRows(view);
    const title=adjacent?.declaration?t('查找同声明字段','Find fields in this declaration'):
      adjacent?t('查找相邻关系','Find adjacent relationships')+' · '+index.labels.get(adjacent.focus):
      members?t('查找成员','Find member')+' · '+index.labels.get(members.node.id):
      route?t('在类型路径中查找','Find in type path'):t('在类图中查找','Find in class diagram');
    function dismiss() {
      if (comparison) {comparison=undefined;positions.clear();}
      dialog.close();
      if (local) dialog.remove();
    }
    const close=button(t('关闭','Close'),cancel);
    const search=el('input','');
    search.type='search';
    search.placeholder=adjacent?t('类型、字段、文件、#组号或 L42:7','Type, field, file, #group or L42:7'):
      members?t('名称、#123 或 L42:7','Name, #123 or L42:7'):
      route?t('类型、字段、文件、#3 或 L42:7','Type, field, file, #3 or L42:7'):t('名称、文件或 L42:7','Name, file or L42:7');
    search.setAttribute('aria-label',search.placeholder);
    const kinds=el('div','uml-find-kinds'),results=el('div','uml-find-results');
    const count=el('output','');
    const prev=view.action('chevron-left',t('上一页','Previous page'),()=>show(page-1));
    const next=view.action('chevron-right',t('下一页','Next page'),()=>show(page+1));
    const header=el('div','uml-find-bar',el('strong','',title),close);
    const seek=el('input','uml-find-seek');
    seek.type='range';seek.min='1';
    seek.title=adjacent?t('跳到关系页','Jump to relationship page'):members?t('跳到成员页','Jump to member page'):
      route?t('跳到路径结果页','Jump to path result page'):t('跳到查找结果页','Jump to search result page');
    seek.setAttribute('aria-label',seek.title);
    const firstHint=el('span',''),lastHint=el('span','');
    const hint=el('span','uml-find-preview',firstHint,lastHint);
    hint.setAttribute('aria-hidden','true');
    const footer=el('div','uml-find-bar',prev,seek,count,hint,next);
    const currentLabel=members?(view.memberIndex(members.node)===undefined?t('当前页','Current page'):t('当前成员','Current member')):
      route?t('当前段','Current link'):t('当前项','Current item');
    const current=button(currentLabel,toggleCurrent,members?'uml-member-current':route?'uml-path-current':'uml-find-current');
    const queryRow=route || members?search:el('div','uml-find-query',search,current);
    const dialog=el('dialog','uml-finder',header,queryRow,kinds,results,footer);
    dialog.oncancel=cancel;
    const saved=members && view.memberMatch?.id===members.node.id?view.memberMatch:undefined;
    let byStep,linkToggle,linked=Boolean(saved?.linked);
    dialog.setAttribute('aria-label',title);
    if (route) dialog.classList.add('uml-path-dialog');
    if (local) dialog.classList.add('uml-member-dialog');
    if (adjacent) dialog.classList.add('uml-adjacent-dialog');
    view.root.append(dialog);
    // One query only. Keep row references and positions, never inactive DOM pages.
    const positions=new Map();
    let kind='all',page=0,matches=entries,scope,previous,position,pending,comparison,currentRank;
    let grouped=false,peer,byType,backToTypes;
    const neighbors=adjacent && !adjacent.declaration && index.groups.get(adjacent.focus).length;
    const directions=directionLabels(t);
    function setPeers(overview,id) {
      grouped=overview;peer=id;
      if (!byType) return;
      const heading=grouped?t('相邻类型','Adjacent types')+' · '+index.labels.get(adjacent.focus):title;
      header.firstElementChild.textContent=heading;
      dialog.setAttribute('aria-label',heading);
      byType.hidden=peer!==undefined;
      byType.textContent=grouped?t('按关系','By link'):t('按类型','By type');
      backToTypes.hidden=!byType.hidden;
      backToTypes.textContent=backToTypes.hidden?'':'← '+t('类型','Types')+' · '+index.labels.get(peer);
      const {counts,entries:rows}=peerScope(adjacent,peer);
      for (const tab of kinds.querySelectorAll('[data-kind]')) {
        const key=tab.dataset.kind,total=key==='all'?rows.length:counts[key];
        tab.textContent=(directions[key] || t('全部','All'))+' · '+total;
        tab.disabled=!total;
      }
    }
    function switchPeers(overview,id) {
      const from=peer;
      comparison=undefined;positions.clear();
      setPeers(overview,id);
      let selected;
      if (overview && from!==undefined) {
        refreshMatches();
        const target=matches.findIndex(row=>row.peer===from);
        show(Math.floor(Math.max(target,0)/resultPage));
        if (target>=0) selected=results.children[target%resultPage];
      } else {
        filter(0,true);
        selected=results.querySelector('[aria-current]');
      }
      (selected || results.querySelector('button') || search).focus();
    }
    function peerChoice(group) {
      const {peer:id,counts}=group;
      const summary=Object.entries(directions).filter(([key])=>counts[key]).map(([key,label])=>label+' '+counts[key]);
      const name=index.labels.get(id);
      const choice=button(el('span','',name),()=>switchPeers(false,id),'uml-peer-result');
      choice.dataset.peer=id;
      choice.append(el('small','',summary.join(' · ')));
      choice.title=t('仅浏览此类型的关系','Browse links with this type')+' · '+name;
      if (currentRank!==undefined && group.entries.includes(entries[currentRank])) choice.setAttribute('aria-current','location');
      return choice;
    }
    function pathRow(group) {
      return group.fields?.get(view.path.chosen[group.step]) || group.first;
    }
    function stepMode() {return Boolean(byStep && view.path?.byStep);}
    function updateStepToggle() {
      const bySegment=stepMode();
      byStep.textContent=bySegment?t('按连线','By link'):t('按段','By step');
      const heading=bySegment?t('类型路径概览','Type path overview'):title;
      header.firstElementChild.textContent=heading;
      dialog.setAttribute('aria-label',heading);
    }
    function switchPathMode() {
      if (!dialog.open || view.stale) return;
      if (comparison) restoreResults();
      // Anchor the same visible page even if the query excludes the cursor.
      const visible=matches.slice(page*resultPage,(page+1)*resultPage);
      const rows=stepMode()?visible.map(pathRow):visible;
      const anchor=rows.find(row=>row.key===view.selected) || rows[0];
      view.path.byStep=!stepMode();
      updateStepToggle();
      refreshMatches();
      const step=anchor && route.choices.get(anchor.edgeIndex);
      const at=stepMode()?matches.findIndex(group=>group.step===step):matches.indexOf(anchor);
      show(Math.floor(Math.max(0,at)/resultPage));
      if (at>=0) results.children[at%resultPage]?.scrollIntoView({block:'nearest'});
    }
    // Index the unfiltered list once per scope. A preview swaps only the
    // active row references, leaving the per-tab scroll positions intact.
    function selectedIndex() {
      if (members || !view.selected) return;
      const owner=adjacent || route || index;
      if (!owner.ranks) {
        owner.ranks=new Map();
        entries.forEach((row,i)=>owner.ranks.set(row.key,i));
      }
      return owner.ranks.get(view.selected);
    }
    function restoreResults() {
      const {value,kind:id,linked:only,rows,number,top,overview,type}=comparison;
      comparison=undefined;
      setPeers(overview,type);
      search.value=value;markKind(id);setLinked(only);
      matches=rows;page=number;
      return top;
    }
    function cancel() {
      if (comparison && !local && !route) {
        const top=restoreResults();
        pending={value:search.value,kind,page,top};
      }
      dismiss();
    }
    function toggleCurrent() {
      if (!dialog.open || view.stale || scope) return;
      if (comparison) {
        const top=restoreResults();
        return show(page,top);
      }
      comparison={value:search.value,kind,linked,rows:matches,number:page,top:results.scrollTop,overview:grouped,type:peer};
      setPeers(false);
      search.value='';markKind('all');setLinked(false);
      if (stepMode()) {
        matches=pathSteps(view,route,entries);
        show(Math.floor(view.path.step/resultPage));
      } else if (members) filter(0,true,true);
      else {matches=entries;show(Math.floor((currentRank ?? 0)/resultPage));}
      revealCurrent();
    }
    // Bind a committed search to its diagram location. A later draft or
    // cancelled search must not overwrite the previous history entry.
    function choose(run) {
      const next=scope ? undefined : {value:search.value,kind,page,top:results.scrollTop};
      dismiss();
      run();
      if (next) position=next;
    }
    function typeRow(row,choice) {
      const tree=pathsFrom(view.index,view.focus),distance=tree.get(row.focus)?.depth;
      const label=distance?t('路径','Path')+' · '+distance:distance===0?t('当前','Current'):t('未连接','No path');
      const path=button(label,()=>{
        if (!dialog.open) return;
        choose(()=>view.trace(pathTo(tree,row.focus)));
      },'uml-trace');
      path.disabled=!distance;
      const from=view.index.labels.get(view.focus),to=view.index.labels.get(row.focus);
      path.title=distance?t('查看最短类型路径','Show a shortest type path')+' · '+from+' ↔ '+to:label;
      path.setAttribute('aria-label',path.title);
      return el('div','uml-type-result',choice,path);
    }
    // A drag reads just the two boundary rows. Build the ten result buttons
    // once on release, without moving the diagram or the source cursor.
    function boundary(row) {
      if (grouped) return index.labels.get(row.peer)+' · '+row.entries.length;
      if (stepMode()) return '#'+(row.step+1)+' · '+stepSummary(view,row).pair;
      const ordinal=members?row.member+1:route?route.choices.get(row.edgeIndex)+1:adjacent?row.page+1:undefined;
      const name=row.label || row.name;
      return [ordinal && '#'+ordinal,'L'+row.line+columnSuffix(row),name,fileName(row.file)].filter(Boolean).join(' · ');
    }
    function preview(number) {
      const start=number*resultPage,end=Math.min(matches.length,start+resultPage);
      const range=matches.length?(start+1)+'–'+end+' / '+matches.length:'0';
      hint.hidden=number===page;
      count.textContent=range;
      if (seek.hidden) return;
      const first=boundary(matches[start]),last=end>start+1?boundary(matches[end-1]):'';
      const text=last?first+' … '+last:first;
      seek.setAttribute('aria-valuetext',range+' · '+text);
      if (!hint.hidden) {
        firstHint.textContent=first;
        lastHint.textContent=last;
      }
    }
    seek.oninput=()=>preview(seek.valueAsNumber-1);
    seek.onpointercancel=()=>{
      seek.value=String(page+1);
      preview(page);
    };
    seek.onchange=()=>{
      const number=seek.valueAsNumber-1;
      if (!view.stale && dialog.open && number!==page) show(number);
    };
    function show(number,top=0) {
      page=number;
      const start=page*resultPage,end=Math.min(matches.length,start+resultPage);
      prev.disabled=!page;next.disabled=end===matches.length;
      const pages=Math.ceil(matches.length/resultPage);
      seek.hidden=pages<=2;
      seek.max=String(Math.max(1,pages));seek.value=String(page+1);
      dialog.classList.toggle('uml-find-paged',!seek.hidden);
      // Keep the thumb under the pointer when the page gains another digit.
      count.style.width=seek.hidden?'':'min(48%, '+(String(matches.length).length*3+4)+'ch)';
      preview(page);
      const buttons=matches.slice(start,end).map((result,i)=>{
        if (grouped) return peerChoice(result);
        const summary=stepMode() && stepSummary(view,result);
        const row=summary?pathRow(result):result;
        const name=summary?'#'+(result.step+1)+' · '+summary.pair:
          members?'#'+(row.member+1)+' · '+row.name:route?route.segment(row.edgeIndex):row.name;
        const choice=button(el('span','',name),event=>{
          if (!dialog.open) return;
          if (!local && !route) return choose(()=>view.locate(row,kind));
          dismiss();
          if (route) {view.path.query=search.value;view.showPathLink(row.edgeIndex);}
          else if (adjacent) {
            view.locateAdjacent(matches,start+i,{kind,query:search.value.trim(),peer});
            if (adjacent.declaration) view.holdSelection(event);
          }
          else if (members) {
            const query=search.value.trim();
            const match=query || linked?{id:members.node.id,query,linked,rows:matches,at:start+i}:undefined;
            view.locateMember(row,match);
          }
        });
        if (summary) {
          choice.dataset.pathStep=result.step+1;
          const counts=el('small','uml-step-count',summary.counts);
          counts.title=summary.detail;
          counts.setAttribute('aria-label',summary.detail);
          choice.append(counts);
        }
        choice.append(el('small','',route?route.field(row.edgeIndex,fileName(row.file)):row.detail+columnSuffix(row)));
        choice.title=row.file+' · L'+row.line+columnSuffix(row);
        choice.dataset.result=row.key;
        if (row.key===view.selected) choice.setAttribute('aria-current','location');
        return kind==='types' && !scope?typeRow(row,choice):choice;
      });
      results.replaceChildren(...buttons);
      current.textContent=comparison?t('返回结果','Back to results'):currentLabel;
      if (!members && !route) current.hidden=!comparison && (Boolean(scope) || currentRank===undefined || !!results.querySelector('[aria-current]'));
      if (!buttons.length) results.append(el('small','',t('没有匹配项','No matches')));
      results.scrollTop=top;
    }
    function refreshMatches() {
      const source=peerScope(adjacent,peer)?.entries || scope?.rows || entries;
      // Switching between fields and steps should not scan a long route
      // again. Keep just one query until the route picker is disposed.
      if (route && route.last?.query===search.value) matches=route.last.rows;
      else {
        matches=matchedRows(source,kind,search.value,{members,route,adjacent,linked,view});
        if (route) route.last={query:search.value,rows:matches};
      }
      if (grouped) matches=peersOf(matches).groups;
      if (stepMode()) matches=pathSteps(view,route,matches);
    }
    function filter(number=0,follow=false,preferSelection=false) {
      refreshMatches();
      if (route) view.path.query=search.value;
      if (adjacent && follow) {
        const find=test=>grouped?matches.findIndex(group=>group.entries.some(test)):matches.findIndex(test);
        const position=matches===entries?(currentRank ?? -1):find(row=>row.page===view.page && row.key===view.selected);
        const anchor=position<0?find(row=>row.page===view.page):position;
        number=Math.floor(Math.max(0,anchor)/resultPage);
      } else if (members && follow) {
        const {node,offsets}=members,start=view.openCards.get(node.id) || 0;
        const selected=view.memberIndex(node);
        const anchor=selected!==undefined && (preferSelection || view.memberPage(selected,node.id).start===start)?selected:start;
        let offset=offsets[anchor];
        if (anchor===selected) {
          for (let i=offset;i<offsets[anchor+1];i++) {
            if (entries[i].key===view.selected) {offset=i;break;}
          }
        }
        if (matches!==entries) offset=matches.indexOf(entries[offset]);
        if (offset<0) {search.value='';setLinked(false);return filter(0,true);}
        number=Math.floor(offset/resultPage);
      } else if (follow) {
        const position=matches===entries?(currentRank ?? -1):
          matches.findIndex(row=>(stepMode()?pathRow(row):row).key===view.selected);
        if (position<0 && search.value) {search.value='';return filter(0,true);}
        number=Math.floor(Math.max(0,position)/resultPage);
      }
      show(number);
    }
    function revealCurrent() {
      results.querySelector('[aria-current]')?.scrollIntoView({block:route?'center':'nearest'});
    }
    function markKind(id) {
      kind=id;
      for (const item of kinds.children) if (item.dataset.kind) item.setAttribute('aria-pressed',String(item.dataset.kind===id));
    }
    function selectKind(id) {
      const active=linked?'linked':kind;
      if (id===active) return;
      if (comparison) {comparison=undefined;positions.clear();}
      positions.set(active,{matches,page,top:results.scrollTop});
      if (members) setLinked(id==='linked');
      else markKind(id);
      const last=positions.get(id);
      if (!last) return filter();
      matches=last.matches;
      show(last.page,last.top);
    }
    function setLinked(value) {
      linked=value;
      linkToggle?.setAttribute('aria-pressed',String(value));
    }
    if (route || members) {
      if (members?.links.length && members.links.length<entries.length) {
        linkToggle=button(t('仅看关系','Linked only')+' · '+members.links.length,()=>{
          selectKind(linked?'all':'linked');
        },'uml-linked-only');
        setLinked(linked);
        kinds.append(linkToggle,current);
      } else {
        kinds.remove();close.before(current);
        if (route && view.path.steps.length>1 && entries.length>view.path.steps.length) {
          byStep=button('',switchPathMode,'uml-by-step');
          header.append(el('div','uml-step-actions',byStep,current,close));
          updateStepToggle();
        }
      }
    } else {
      const categories=adjacent?Object.entries(directions):
        [['types',t('类型','Types')],['members',t('成员','Members')],['relations',t('关系','Relationships')]];
      for (const [id,label] of [['all',t('全部','All')],...categories]) {
        if (adjacent && id!=='all' && !adjacent.counts[id]) continue;
        const tab=button(label,()=>selectKind(id));
        if (adjacent) tab.textContent+=' · '+(adjacent.counts[id] || entries.length);
        tab.dataset.kind=id;tab.setAttribute('aria-pressed',String(id===kind));kinds.append(tab);
      }
      if (neighbors>1 && neighbors<entries.length) {
        byType=button('',()=>switchPeers(!grouped),'uml-by-type');
        close.before(byType);
        backToTypes=button('',()=>switchPeers(true),'uml-peer-back');
        kinds.append(backToTypes);
      } else if (adjacent && kinds.childElementCount<=2) kinds.remove();
    }
    search.oninput=()=>{positions.clear();scope=previous=pending=comparison=undefined;filter();};
    search.onkeydown=event=>{
      if (event.isComposing) return;
      const first=results.querySelector('button');
      if (event.key==='Enter') first?.click();
      if (event.key==='ArrowDown' && first) {event.preventDefault();first.focus();}
    };
    return {
      get position(){return position;},
      restore(saved){position=pending=saved;},
      open(ambiguous){
        currentRank=selectedIndex();
        let top;
        if (adjacent) {
          const last=view.adjacentFilter;
          const resume=last && last.declaration===adjacent.declaration && last.key===view.selected && last.page===view.page;
          setPeers(false,resume?last.peer:undefined);
          search.value=resume?last.query:'';
          markKind(resume?last.kind:'all');
          if (resume && view.adjacentWalk) {
            matches=view.adjacentWalk.rows;
            show(Math.floor(last.at/resultPage));
          } else filter(0,true);
        } else if (saved && saved.rows[saved.at].key===view.selected &&
            view.openCards.get(saved.id)===view.memberPage(saved.rows[saved.at].member,saved.id).start) {
          search.value=saved.query;
          matches=saved.rows;
          show(Math.floor(saved.at/resultPage));
        } else if (route || members) {
          search.value=(route?view.path:saved)?.query || '';
          filter(0,true);
        } else if (ambiguous) {
          previous??={value:search.value,kind,page};
          scope=ambiguous;
          search.value='L'+scope.line;
          positions.clear();markKind('all');filter();
        } else if (pending || scope) {
          // Rebuild only when Find opens. History retains no filtered rows.
          const saved=pending || previous;
          const sameQuery=!scope && search.value===saved.value;
          const rows=sameQuery && (kind===saved.kind?matches:positions.get(saved.kind)?.matches);
          if (!sameQuery) positions.clear();
          scope=pending=previous=undefined;
          search.value=saved.value;markKind(saved.kind);top=saved.top;
          if (rows) {matches=rows;show(saved.page);}
          else filter(saved.page);
        } else show(page);
        dialog.showModal();search.focus();search.select();
        if (top!==undefined) results.scrollTop=top;
        if (local) dialog.addEventListener('close',()=>{
          dialog.remove();
          if (view.localPicker===this) view.localPicker=undefined;
        },{once:true});
        revealCurrent();
      },
      dispose(){dialog.close();dialog.remove();}
    };
  }

  // Preview from the page plan or the current filtered list. Dragging only
  // updates the caption. Commit once on release (or a native keyboard step).
  function relationshipSeek(view,total,title,describe,move) {
    if (total<5) return;
    const slider=el('input',''),caption=el('span','');
    slider.type='range';slider.min='1';slider.max=String(total);
    slider.setAttribute('aria-label',title);
    caption.hidden=true;caption.setAttribute('aria-hidden','true');
    const root=el('div','uml-relationship-seek',slider,caption);
    function preview(at) {
      const text=(at+1)+' / '+total+' · '+describe(at);
      caption.textContent=text;
      slider.setAttribute('aria-valuetext',text);
    }
    slider.oninput=()=>{
      preview(slider.valueAsNumber-1);
      caption.hidden=slider.value===slider.defaultValue;
    };
    slider.onchange=()=>{
      caption.hidden=true;
      if (!view.stale && view.foot.contains(root)) move(slider.valueAsNumber-1);
    };
    return {root,slider,update(at){
      caption.hidden=true;
      slider.disabled=view.stale;slider.defaultValue=slider.value=String(at+1);preview(at);
    }};
  }

  function groupCaption(index,{groups}) {
    const first=groups[0],last=groups.at(-1);
    const start=first[1][0].edge.label || index.labels.get(first[0]);
    const end=last[1].at(-1).edge.label || index.labels.get(last[0]);
    return start===end?start:start+' … '+end;
  }

  function fieldKey(edge) {
    if (edge?.member!==undefined) return edge.from+':member:'+edge.member;
  }

  // Keep reading from the receiver unless the new field points elsewhere.
  function fieldFocus(current,edge) {
    return current===edge.to?current:edge.from;
  }

  // Keep one member-to-page map on the declaring type, including fields
  // that point to other types. Reuse it when reading from any receiver.
  function expandedFieldPages(index,owner) {
    const plan=relationshipPlan(index,owner);
    if (plan.fieldPages) return plan.fieldPages;
    const fields=new Map();
    eachRelationship(index,owner,({edge},page)=>{
      if (edge.from===owner && edge.to!==owner && edge.member!==undefined && !fields.has(edge.member)) {
        fields.set(edge.member,page);
      }
    });
    return plan.fieldPages=fields;
  }

  // A shared declaration identifies a wire only if it was already selected.
  function indexField(positions,edge,id) {
    const key=fieldKey(edge);
    if (key) positions.set(key,positions.has(key)?-1:id);
  }

  function reverseDirection(kind) {
    return kind==='incoming'?'outgoing':kind==='outgoing'?'incoming':kind;
  }

  // A peer walk's order and edge identities are identical at both ends.
  // Reuse the matched rows on return without indexing the other hub.
  const reverseLists=new WeakMap();
  function reversedPeers(rows,shift) {
    if (reverseLists.has(rows)) return reverseLists.get(rows);
    const reversed=rows.map(row=>{
      const page=row.page+shift;
      return {...row,focus:row.peer,peer:row.focus,kind:reverseDirection(row.kind),page,
        detail:row.detail.replace(/^#\d+/,'#'+(page+1))};
    });
    reverseLists.set(rows,reversed);
    reverseLists.set(reversed,rows);
    return reversed;
  }

  function reverseFilter(filter,focus,page) {
    const shift=page-filter.page;
    const query=shift?filter.query.replace(/(^|\s)#(\d+)(?=\s|$)/g,(_,space,n)=>space+'#'+(Number(n)+shift)):filter.query;
    return {...filter,query,page,kind:reverseDirection(filter.kind),peer:filter.declaration?undefined:focus};
  }

  // Reuse the footer for the active list. The controls stay in the same
  // position as labels change, even when the next edge is on another page.
  function adjacentWalk(view,chosen,positions) {
    const {t}=view;
    const {declaration,kind,query,peer}=view.adjacentFilter;
    const scope=declaration && declarationRows(view,declaration);
    const swapPeer=peer!==undefined && peer!==view.focus;
    let match=scope?.match;
    if (!match || match.query!==query || (chosen && chosen!==match.rows)) {
      const rows=chosen || matchedRows((scope || peerScope(adjacentRows(view),peer)).entries,kind,query,{adjacent:true});
      match={query,rows,positions};
      if (scope) scope.match=match;
    }
    const {rows}=match;
    const direction=declaration?t('同声明字段','Fields'):directionLabels(t)[kind] || t('关系','Links');
    function position(key) {
      if (!key) return -1;
      const {at}=view.adjacentFilter;
      if (rows[at].key===key || fieldKey(rows[at].edge)===key) return at;
      // A click on a field with two declarators must not guess a wire.
      // The active walk shares this reverse index across pages and source picks.
      if (!match.positions) {
        const positions=match.positions=new Map();
        rows.forEach((row,i)=>{
          positions.set(row.key,i);
          indexField(positions,row.edge,i);
        });
      }
      return match.positions.get(key) ?? -1;
    }
    const step=(by,title)=>{
      const action=view.action(by<0?'chevron-left':'chevron-right',title,event=>{
        const {at}=view.adjacentFilter;
        view.locateAdjacent(rows,(at+by+rows.length)%rows.length,view.adjacentFilter,by);
        if (declaration || swapPeer) view.holdSelection(event);
      });
      action.dataset.linkStep=String(by);
      return action;
    };
    const count=el('output',''),name=el('span','');
    const find=button(count,()=>view.openLocal({adjacent:scope || adjacentRows(view)}),'uml-adjacent-find');
    find.append(name);find.setAttribute('aria-haspopup','dialog');
    count.setAttribute('aria-live','polite');
    const close=button('×',()=>{
      view.adjacentWalk=view.adjacentFilter=undefined;
      view.highlight();
      view.relationshipControls();
      (view.foot.querySelector('.uml-adjacent-find') || view.grid.querySelector('button.picked') || view.picker).focus({preventScroll:true});
    });
    close.title=declaration?t('结束字段浏览','End field navigation'):t('结束关系浏览','End relationship navigation');
    close.setAttribute('aria-label',close.title);
    const prev=declaration?t('上一个匹配字段','Previous matching field'):t('上一条关系','Previous relationship');
    const next=declaration?t('下一个匹配字段','Next matching field'):t('下一条关系','Next relationship');
    const bar=el('div','uml-adjacent-walk',step(-1,prev),find,step(1,next),close);
    if (swapPeer) {
      const swap=button('⇄',event=>{
        if (view.stale || !view.foot.contains(bar)) return;
        view.visit(peer,true);
        view.holdSelection(event);
        view.foot.querySelector('.uml-peer-swap')?.focus({preventScroll:true});
      },'uml-peer-swap');
      swap.title=t('切换到关系另一端','Switch to the other type')+' · '+view.index.labels.get(peer);
      swap.setAttribute('aria-label',swap.title);
      close.before(swap);
    }
    const jump=declaration?t('定位匹配字段','Go to matching field'):t('定位匹配关系','Go to matching relationship');
    const seek=relationshipSeek(view,rows.length,jump,at=>rows[at].name,at=>{
      view.locateAdjacent(rows,at,view.adjacentFilter,'seek');
    });
    if (seek) seek.slider.dataset.linkStep='seek';
    return {bar,rows,position,seek,get positions(){return match.positions;},update(at){
      seek?.update(at);
      const current=rows[at];
      count.textContent=direction+' '+(at+1)+' / '+rows.length;
      name.textContent=swapPeer && current.edge.label?
        current.edge.label+(current.kind==='incoming'?' ← ':' → ')+view.index.labels.get(peer):current.name;
      const title=declaration?t('查找同声明字段','Find fields in this declaration'):t('查找相邻关系','Find adjacent relationships');
      find.title=[title,view.adjacentFilter.query,current.name,current.detail].filter(Boolean).join(' · ');
      find.setAttribute('aria-label',count.textContent+' · '+find.title);
    }};
  }

  function pathBar(view,steps) {
    const {index,t}=view;
    const choices=new Map(),fields=new Map();
    steps.forEach(({links},step)=>{
      for (const {index:id,edge} of links) {
        choices.set(id,step);
        indexField(fields,edge,id);
      }
    });
    function segment(id) {
      const edge=view.diagram.edges[id],step=choices.get(id),{from,to}=steps[step];
      const direction=edge.from===from?' → ':' ← ';
      const pair=index.labels.get(from)+direction+index.labels.get(to);
      return (step+1)+' / '+steps.length+' · '+pair;
    }
    function field(id,file) {
      const edge=view.diagram.edges[id];
      return [edge.label,(!edge.label || file) && view.terms[edge.kind],file,'L'+edge.line+columnSuffix(edge),
        edge.conditional && t('条件','Conditional')].filter(Boolean).join(' · ');
    }
    const describe=id=>segment(id)+' · '+field(id);
    // Mount only one page on demand for long paths and pairs with many fields.
    let picker,list;
    const title=t('类型路径','Type path')+' · '+index.labels.get(steps[0].from)+' ↔ '+index.labels.get(steps.at(-1).to);
    if (choices.size>resultPage) {
      picker=button('',()=>{
        list??=finder(view,{route:{choices,segment,field}});
        list.open();
      },'uml-path-open');
      picker.setAttribute('aria-haspopup','dialog');
    } else {
      picker=el('select','');
      picker.setAttribute('aria-label',title);
      for (const id of choices.keys()) {
        const option=el('option','',describe(id));
        option.value=String(id);picker.append(option);
      }
      picker.onchange=()=>view.showPathLink(Number(picker.value));
    }
    const caption=el('span','');
    caption.setAttribute('aria-hidden','true');
    const control=el('label','uml-path-choice',caption,ThreadStudioUI.toolIcon('chevron-down'),picker);
    const prev=view.action('chevron-left',t('上一段关系','Previous link'),()=>view.showPathLink(view.path.chosen[view.path.step-1]));
    const next=view.action('chevron-right',t('下一段关系','Next link'),()=>view.showPathLink(view.path.chosen[view.path.step+1]));
    const back=button(t('返回起点','Back to start'),()=>view.revisit(view.back));
    back.title=title;
    const root=el('div','uml-path',prev,control,next,back);
    return {
      root,picker,
      dispose(){list?.dispose();root.remove();},
      edgeFor(key) {
        if (key.startsWith('edge:')) {
          const id=Number(key.slice(5));
          return choices.has(id)?id:-1;
        }
        const current=view.path.chosen[view.path.step];
        return fieldKey(view.diagram.edges[current])===key?current:(fields.get(key) ?? -1);
      },
      select(id) {
        const step=choices.get(id);
        if (step===undefined) return false;
        view.path.step=step;view.path.chosen[step]=id;
        picker.value=String(id);
        caption.textContent=describe(id);
        if (picker.tagName==='BUTTON') {
          picker.title=t('在类型路径中查找','Find in type path')+' · '+caption.textContent;
          picker.setAttribute('aria-label',picker.title);
        } else picker.title=caption.textContent;
        prev.disabled=!step;next.disabled=step===steps.length-1;
        return true;
      }
    };
  }

  function declares(item,edge) {
    if (!edge || !item.hasAttribute('data-uml-member')) return false;
    if (edge.member!==undefined) return item.dataset.pick===edge.from+':member:'+edge.member;
    return Number(item.dataset.line)===edge.line && item.closest('.uml-card')?.dataset.owner===edge.from &&
      item.dataset.umlMember.split(/[^\w]+/).includes(edge.label);
  }

  // A declaration can have several declarators. Preserve edge identity on
  // off-page shortcuts and share the row only for a visible declaration.
  function declarationPort(card,{edge,index}) {
    return card.querySelector('[data-member-index="'+edge.member+'"],[data-port-edge="'+index+'"]');
  }

  // Cache exact identifier positions once per declaration. Repeated names
  // (e.g. an array bound) stay on the whole-row action.
  const fieldOffsets=new WeakMap();
  function declarationLabel(view,member,choices,remote) {
    const text=member.name,links=choices || remote;
    if (!links || (links.length===1 && links[0].page===undefined)) return text;
    let offsets=fieldOffsets.get(member);
    if (!offsets) {
      offsets=new Map();
      for (const {0:name,index} of text.matchAll(/\b[A-Za-z_]\w*\b/g)) {
        if (text[index+name.length]==='…') continue;
        offsets.set(name,offsets.has(name)?-1:index);
      }
      fieldOffsets.set(member,offsets);
    }
    // Preserve the complete text and its part boundaries across theme paints.
    const parts=document.createDocumentFragment();
    let start=0;
    let fields=links;
    if (links.some(link=>link.step)) {
      const scope=declarationLinks(view,fieldKey(links[0].edge));
      // A shortened preview can have thousands of undisplayed fields.
      scope.visible??=scope.links.filter(({edge})=>offsets.get(edge.label)>=0);
      fields=scope.visible;
    }
    for (const {edge,index,page} of fields) {
      const at=offsets.get(edge.label);
      if (at===undefined || at<start) continue;
      if (start<at) parts.append(el('span','',text.slice(start,at)));
      const field=el('span','',edge.label);
      // A receiver can keep its focus only when this wire joins the same
      // two types. Otherwise use the owner's page, even for equal numbers.
      const pivot=fieldFocus(view.focus,edge)!==view.focus;
      const target=remote && edge.to===view.focus?peerPage(view.index,edge.from,edge.to,page):page;
      if (target!==undefined && (pivot || target!==view.page)) {
        field.dataset.fieldJump=index;
        field.dataset.fieldPage=target;
        field.title=view.t('定位连线并打开源码','Locate connection and open source')+' · #'+(target+1)+' · '+edge.label;
        if (pivot) field.title+=' · '+view.index.labels.get(edge.from)+' → '+view.index.labels.get(edge.to);
      } else field.dataset.inlineEdge=index;
      parts.append(field);
      start=at+edge.label.length;
    }
    if (!start) return text;
    if (start<text.length) parts.append(el('span','',text.slice(start)));
    return parts;
  }

  // One reusable row for a selected link whose endpoints cannot fit together.
  // The owner can be on either side after pivoting to the referenced type.
  function linkLocator(view) {
    const {t,canvas}=view;
    let current,preferred,bounds,group,groupPosition;
    function point(reveal) {
      if (!current || !preferred) return;
      if (reveal && preferred==='source' && current.edge.member!==undefined && !view.grid.querySelector('.uml-evidence')) {
        view.revealField(current.edge,true);
        view.highlight();
      }
      return parts(current)[preferred];
    }
    function endpoint(name) {
      const item=button('',()=>{
        const link=current;
        if (!link || view.stale || root.hidden) return;
        prefer(name);
        view.revealInCanvas(link.label,point(true));
      });
      item.dataset.end=name;
      return item;
    }
    const source=endpoint('source'),wire=endpoint('wire'),target=endpoint('target');
    const root=el('div','uml-link-locator',source,wire,target);
    root.hidden=true;
    root.setAttribute('role','group');
    root.setAttribute('aria-label',t('定位选中关系','Locate selected relationship'));
    function parts(link) {
      const forward=link.edge.from===view.focus;
      const owner=forward?link.focusCard:link.target,other=forward?link.target:link.focusCard;
      return {source:owner.querySelector('.uml-evidence') || owner.querySelector('.uml-heading'),
        wire:link.label,target:other.querySelector('.uml-heading')};
    }
    function prefer(name) {
      if (!current) name=undefined;
      if (preferred===name) return;
      preferred=name;
      for (const item of root.children) {
        if (item.dataset.end===name) item.setAttribute('aria-current','location');
        else item.removeAttribute('aria-current');
      }
    }
    function measure(points) {
      const area=canvas.getBoundingClientRect(),boxes={};
      for (const [name,node] of Object.entries(points)) boxes[name]=node.getBoundingClientRect();
      return {boxes,width:canvas.clientWidth,height:canvas.clientHeight,
        left:area.left-canvas.scrollLeft,top:area.top-canvas.scrollTop};
    }
    // History never holds a detached card. Preserve manual panning when
    // the reader deliberately moved away from the chosen endpoint.
    function capture(layout) {
      if (!current && !group) return;
      const end=group?'group':preferred;
      layout??=measure({[end]:group || point()});
      const {width,height,boxes}=layout,box=boxes[end];
      const left=layout.left+canvas.scrollLeft,top=layout.top+canvas.scrollTop;
      const visible=width>0 && height>0 && box.top>=top-2 && box.bottom<=top+height+2 &&
        box.left>=left-2 && box.right<=left+width+2;
      return {end,visible,width,height};
    }
    function restore(position) {
      if (!position) return;
      if (position.end==='group') {
        if (!group || capture(bounds).visible) return;
      } else {
        if (!current) return;
        prefer(position.end);
      }
      if (!position.visible || (position.width===canvas.clientWidth && position.height===canvas.clientHeight)) return;
      const anchor=group || point();
      view.revealInCanvas(anchor,anchor,true);
    }
    // A narrow-to-wide reflow can clamp scrollTop before ResizeObserver
    // runs. Retain visibility from the old viewport, not the clamped one.
    function trackGroup() {
      if (group && bounds.width===canvas.clientWidth && bounds.height===canvas.clientHeight) {
        groupPosition=capture(bounds);
      }
    }
    canvas.addEventListener('scroll',trackGroup);
    function set(item,text,title) {
      item.replaceChildren(el('span','',text));
      item.title=title;
      item.setAttribute('aria-label',title);
    }
    function update(resized=false) {
      const link=!view.stale && view.connections.find(item=>item.label.dataset.pick===view.selected);
      if (!link) {
        root.hidden=true;current=undefined;prefer(undefined);
        // A dense pair has just one lane. Its middle label is a stable
        // reading point while the user has not picked any particular wire.
        const dense=!view.stale && !view.selected && view.connections.length &&
          relationshipPages(view.index,view.focus)[view.page]?.total;
        const label=dense?view.connections[Math.floor(view.connections.length/2)].label:undefined;
        const previous=resized && label===group && groupPosition;
        group=label;
        bounds=group?measure({group}):undefined;
        restore(previous);
        trackGroup();
        return;
      }
      group=groupPosition=undefined;
      const {edge}=link,points=parts(link);
      const hiddenField=edge.member!==undefined && !points.source.classList.contains('uml-evidence');
      // Cache the same three rectangles used to size the locator. A split
      // resize can then test the previous layout without tracking pan events.
      const previous=resized && current===link && capture(bounds);
      bounds=measure(points);
      const {width,height,boxes}=bounds,rects=Object.values(boxes);
      const span=(a,b)=>Math.max(...rects.map(box=>box[b]))-Math.min(...rects.map(box=>box[a]));
      root.hidden=!hiddenField && span('top','bottom')<=height && span('left','right')<=width;
      if (current===link) return restore(previous);
      current=link;prefer('wire');
      const {nodes,labels}=view.index;
      const suffix=edge.kind!=='inheritance' && edge.label?'.'+edge.label:'';
      set(source,nodes.get(edge.from).name,t('定位声明','Locate declaration')+' · '+labels.get(edge.from)+suffix);
      if (suffix) source.append(el('span','',suffix));
      set(wire,view.terms[edge.kind]+' →',t('定位连线','Locate connection')+' · '+link.label.title);
      set(target,nodes.get(edge.to).name,t('定位目标类型','Locate target type')+' · '+labels.get(edge.to));
    }
    return {root,update,point,prefer,capture,restore,group:()=>group};
  }

  class ClassDiagram {
    constructor({t,onLine,onExportClassDiagram}) {
      this.t=t;this.onLine=onLine;this.export=onExportClassDiagram;this.scale=1;this.page=0;
      this.terms={association:t('关联','Association'),composition:t('组合','Composition'),inheritance:t('继承','Inheritance')};
      this.openCards=new Map();this.memberWindows=new Map();
      this.connections=[];this.traced=new Set();
      this.back=[];this.forward=[];
      this.toolbar=el('div','uml-tools');this.grid=el('div','uml-layout');
      // Measure the grid's available width in diagram units. The scroll
      // viewport stays unscaled so zoom does not enlarge its scrollbars.
      this.sheet=el('div','uml-sheet',this.grid);
      this.canvas=el('div','uml-canvas',this.sheet);this.canvas.tabIndex=0;
      this.canvas.setAttribute('aria-label',t('类图画布','Class diagram canvas'));
      this.locator=linkLocator(this);
      this.foot=el('footer','uml-footer');
      this.root=el('section','uml-workspace',this.toolbar,this.canvas,this.locator.root,this.foot);
      this.resize=new ResizeObserver(entries=>{
        if (entries.some(entry=>entry.target===this.grid)) this.drawWires();
        this.locator.update(true);
      });
      this.resize.observe(this.grid);this.resize.observe(this.canvas);
      this.diagramId='uml-'+Math.random().toString(36).slice(2);
      this.bindCanvas();
    }

    dispose() { this.closeHistory();this.endPath();this.finder?.dispose();this.localPicker?.dispose();this.resize.disconnect(); }

    closeHistory() {
      if (!this.historyDialog) return;
      this.historyDialog.close();
      this.historyDialog.remove();
      this.historyDialog=undefined;
    }

    // Set this after rendering. Replacing cards clears any previous pointer
    // position and can put another wire under the mouse without a real move.
    holdSelection(event) {
      if (event.detail) this.holdWire={x:event.screenX,y:event.screenY};
    }

    bindCanvas() {
      const view=this.canvas;
      const preview=target=>{
        const item=target?.closest?.('[data-uml-edge],[data-member-index],[data-port-edge],[data-field-edge],[data-inline-edge],[data-field-jump]');
        const next=this.grid.contains(item)?item:undefined;
        if (next!==this.preview) this.traceRelationship(next);
      };
      // Chromium can synthesize out, over and move when the next batch
      // wraps under a stationary mouse. Click coordinates are integral,
      // while pointer events can carry fractional display pixels.
      const release=()=>{this.holdWire=undefined;};
      const pointerPreview=(event,target)=>{
        const at=this.holdWire;
        if (at && Math.abs(event.screenX-at.x)<1 && Math.abs(event.screenY-at.y)<1) return;
        release();preview(target);
      };
      this.root.addEventListener('pointerdown',release,true);
      this.root.addEventListener('keydown',release,true);
      this.grid.addEventListener('pointerover',e=>pointerPreview(e,e.target));
      this.grid.addEventListener('pointerout',e=>pointerPreview(e,e.relatedTarget));
      this.grid.addEventListener('pointercancel',()=>{release();preview();});
      this.grid.addEventListener('focusin',event=>{
        if (event.target.matches(':focus-visible')) preview(event.target);
      });
      this.grid.addEventListener('focusout',()=>preview());
      let drag;
      view.addEventListener('pointerdown',e=>{
        if(e.button || e.target.closest('button,select,path[data-uml-edge]')) return;
        drag={x:e.clientX,y:e.clientY,left:view.scrollLeft,top:view.scrollTop};
        view.setPointerCapture(e.pointerId);view.classList.add('dragging');
      });
      view.addEventListener('pointermove',e=>{
        if (this.holdWire) pointerPreview(e,e.target);
        if (drag) view.scrollTo(drag.left+drag.x-e.clientX,drag.top+drag.y-e.clientY);
      });
      view.addEventListener('lostpointercapture',()=>{drag=undefined;view.classList.remove('dragging');});
      view.addEventListener('wheel',e=>{
        if (!e.ctrlKey) return;
        e.preventDefault();
        this.zoom(this.scale+(e.deltaY<0?.15:-.15),e.target.closest('button[data-pick]') || undefined);
      },{passive:false});
    }

    selection(reveal=false) {
      if (!this.selected || this.stale) return;
      const target=this.locator.point(reveal) || this.grid.querySelector('button.picked');
      if (target || !reveal) return target;
      // The reader may have paged a long member card away from the cursor.
      const field=this.selected.match(/^(.*):member:(\d+)$/);
      if (field && this.index.nodes.has(field[1])) {
        this.revealField({from:field[1],member:Number(field[2])},true);
        this.highlight();
        return this.grid.querySelector('button.picked');
      }
    }

    centerSelection() {
      this.zoom(1,null);
      const target=this.selection(true);
      if (target) this.revealInCanvas(target,target,true);
      else this.canvas.scrollTo(0,0);
    }

    zoom(value,anchor) {
      const scale=Math.max(.55,Math.min(1.75,value));
      if (scale===this.scale) return;
      // Keep a visible declaration or label under the reader's eye, even
      // when a split goes from side-by-side cards to a vertical stack.
      const toolbar=anchor===undefined;
      if (toolbar) anchor=this.selection() || this.locator.group();
      const group=toolbar && anchor?.hasAttribute('data-uml-edge') &&
        (this.locator.group() || this.grid.classList.contains('uml-field-pair'));
      const atTop=group && this.canvas.scrollTop===0;
      const old=anchor?.getBoundingClientRect(),area=anchor && this.canvas.getBoundingClientRect();
      this.scale=scale;
      this.applyScale();
      this.locator.update();
      if (!old || old.bottom<=area.top || old.top>=area.bottom || old.right<=area.left || old.left>=area.right) return;
      const next=anchor.getBoundingClientRect();
      // A group can grow around its middle and push the first label above
      // the viewport. Keep the header at the top until the group needs room.
      this.canvas.scrollBy(next.left-old.left+(next.width-old.width)/2,atTop?0:next.top-old.top+(next.height-old.height)/2);
      if (group) this.revealGroup(anchor);
      else this.revealInCanvas(anchor,anchor);
    }

    applyScale() {
      this.sheet.style.zoom=String(this.scale);
      this.percent.textContent=Math.round(this.scale*100)+'%';
      this.drawWires();
    }

    update(diagram,stale,uri,version) {
      const changed=this.uri!==uri || this.version!==version;
      if (changed || stale || this.diagram!==diagram || !diagram.nodes.length) {
        this.closeHistory();
        this.finder?.dispose();this.finder=undefined;
        this.localPicker?.dispose();this.localPicker=undefined;
        this.ambiguous=undefined;
        this.endPath();
        this.memberMatch=this.adjacentFilter=this.adjacentWalk=undefined;
        for (const item of [...this.back,...this.forward]) item.path=item.memberMatch=item.adjacentFilter=item.search=item.position=undefined;
      }
      if (!diagram.nodes.length) {
        this.diagram=diagram;this.focus=undefined;this.connections=[];this.fans=undefined;this.selected=undefined;
        this.openCards.clear();this.memberWindows.clear();
        this.traceRelationship();this.locator.update();
        this.index=undefined;this.picker=undefined;this.back=[];this.forward=[];
        this.toolbar.replaceChildren();this.foot.replaceChildren();
        this.grid.classList.add('empty');
        this.grid.replaceChildren(el('p','',this.t('当前文件没有可绘制的类型定义。','No type definitions to diagram in this file.')));
        return;
      }
      this.grid.classList.remove('empty');
      const previous=this.uri===uri && this.index?.nodes.get(this.focus);
      if (changed || this.diagram!==diagram) {
        this.index=indexDiagram(diagram);
        if (!changed) {
          this.back=this.back.filter(item=>this.index.nodes.has(item.focus));
          this.forward=this.forward.filter(item=>this.index.nodes.has(item.focus));
        }
        this.picker=select(this.t('聚焦类型','Focus type'),this.index.labels,this.focus,id=>this.visit(id));
      }
      if (changed || !this.index.nodes.has(this.focus)) {
        this.back=[];this.forward=[];
        const matches=previous?diagram.nodes.filter(n=>n.kind===previous.kind && n.name===previous.name && n.file===previous.file):[];
        if (matches.length===1) this.focus=matches[0].id;
        else {
          this.focus=this.index.initial;this.page=0;this.scale=1;
          this.canvas.scrollTo(0,0);
        }
        this.selected=undefined;this.openCards.clear();this.memberWindows.clear();
      }
      this.uri=uri;this.version=version;this.diagram=diagram;this.stale=stale;this.render();
    }

    remember(stack) {
      this.closeHistory();
      const {focus,page,selected,scale,canvas,path,memberMatch,adjacentFilter}=this;
      stack.push({focus,page,selected,scale,path,memberMatch,adjacentFilter,search:this.finder?.position,
        openCards:new Map(this.openCards),memberWindows:new Map(this.memberWindows),
        left:canvas.scrollLeft,top:canvas.scrollTop,position:this.locator.capture()});
      if (stack.length>historyLimit) stack.shift();
      this.adjacentFilter=this.adjacentWalk=undefined;
      this.clearMemberMatch();
      this.endPath();
    }

    endPath() {
      this.pathBar?.dispose();
      this.pathBar=undefined;this.path=undefined;
    }

    trace(steps) {
      if (!steps.length || this.stale) return;
      this.remember(this.back);this.forward=[];
      this.path={steps,chosen:steps.map(step=>step.links[0].index)};
      this.showPathLink(this.path.chosen[0]);
    }

    followPath(key,origin) {
      if (!this.pathBar) return false;
      const id=this.pathBar.edgeFor(key);
      if (id<0) return false;
      this.showPathLink(id,origin);
      return true;
    }

    showPathLink(id,origin) {
      const row=this.index.byEdge[id];
      if (!row || this.stale) return;
      // Keep the current layout when the same pair is already in view.
      // A jump to a different group still belongs to this path's history.
      if (origin && this.grid.querySelector('button[data-uml-edge="'+id+'"]')) {
        this.selected=row.key;
        this.revealField(this.diagram.edges[id],true);
        this.highlight();
      } else this.reveal(row,false);
      const label=this.grid.querySelector('button.picked'),field=this.grid.querySelector('.uml-evidence');
      this.revealInCanvas(label,field);
      if (!origin) this.pathBar.picker.focus({preventScroll:true});
      else if (origin!=='source') (origin==='field'?field:label).focus({preventScroll:true});
    }

    visit(id,viaCard=false) {
      if (id===this.focus || !this.index.nodes.has(id)) return;
      const {focus,adjacentFilter:filter,adjacentWalk:walk}=this;
      this.remember(this.back);this.forward=[];
      let selected,keepLink;
      if (viaCard) {
        // A pair is ordered identically at both ends. Only its first page
        // can move. Look up that page and inspect at most one visible batch.
        const plan=relationshipPlan(this.index,this.focus);
        const page=plan.pages[this.page];
        const peers=this.connections.filter(link=>link.target.dataset.owner===id);
        const picked=peers.find(link=>link.label.dataset.pick===this.selected);
        keepLink=!!picked;
        selected=picked || ((page.total || peers.length)===1?peers[0]:undefined);
        this.page=peerPage(this.index,this.focus,id,this.page);
      } else this.page=0;
      this.focus=id;
      this.selected=selected?'edge:'+selected.index:undefined;
      if (keepLink && filter?.key===this.selected && (filter.declaration || filter.peer===id)) {
        this.adjacentFilter=reverseFilter(filter,focus,this.page);
        if (walk) {
          const reversed=filter.declaration?undefined:reversedPeers(walk.rows,this.page-filter.page);
          this.adjacentWalk=adjacentWalk(this,reversed,walk.positions);
        }
      }
      if (selected?.edge.member!==undefined) this.followMemberPage(selected.edge.from,selected.edge.member);
      this.render();this.canvas.scrollTo(0,0);
      const anchor=keepLink && this.selection();
      if (anchor) this.revealInCanvas(anchor,anchor,true);
      this.picker.focus({preventScroll:true});
    }

    revisit(from,distance=1) {
      const item=from.at(-distance);
      if (!item || !this.index.nodes.has(item.focus)) return;
      const opposite=from===this.back?this.forward:this.back;
      this.remember(opposite);
      // Transfer intermediate snapshots as-is. Only the destination needs
      // layout, even when it is dozens of types away.
      for (let i=1;i<distance;i++) opposite.push(from.pop());
      from.pop();
      const {left,top,search,position,...state}=item;
      const pair=this.retainedPair(state.focus,state.page,state.openCards);
      Object.assign(this,state);
      this.finder?.restore(search);
      // Keep only the small query and ordinal in each history snapshot.
      // Recreate the active list once when this location is revisited.
      if (this.adjacentFilter?.total>1) this.adjacentWalk=adjacentWalk(this);
      if (!this.back.length) this.endPath();
      this.render(pair);this.canvas.scrollTo(left,top);
      this.locator.restore(position);
      const action=this.toolbar.querySelector(from===this.back?'.uml-back':'.uml-forward');
      (action.disabled?this.picker:action).focus({preventScroll:true});
    }

    // Member searches and source locations belong to the declaring card.
    // Keep the receiver in focus when following one of its incoming wires.
    memberFocus(row) {
      const edge=this.diagram.edges[row.edgeIndex];
      return edge?fieldFocus(this.focus,edge):row.focus;
    }

    reveal(row,remember=true,focus=row.focus) {
      const page=focus!==row.focus?peerPage(this.index,row.focus,focus,row.page):
        row.page ?? (focus===this.focus?this.page:0);
      if (remember && (focus!==this.focus || row.key!==this.selected || page!==this.page)) {
        this.remember(this.back);this.forward=[];
      }
      this.focus=focus;this.selected=row.key;this.page=page;
      if (row.member!==undefined) this.followMemberPage(row.focus,row.member,true);
      this.render();
    }

    locate(row,kind) {
      this.reveal(row);
      if (kind==='members') this.locator.prefer('source');
      const target=(kind==='members' && this.grid.querySelector('.uml-evidence')) || this.grid.querySelector('button.picked');
      target?.focus({preventScroll:true});
      target?.scrollIntoView({block:'nearest',inline:'nearest'});
    }

    findMember(node) {
      if (!this.index.memberLists?.has(node.id)) findRows(this,node);
      this.openLocal({members:this.index.memberLists.get(node.id)});
    }

    openLocal(options) {
      this.localPicker?.dispose();
      this.localPicker=finder(this,options);
      this.localPicker.open();
    }

    locateAdjacent(rows,at,{kind,query,peer},step) {
      const {focus,key,page,declaration}=rows[at];
      if (this.stale || focus!==this.focus) return;
      // A single neighbor has no By type picker. Its whole walk already
      // belongs to this pair, including a filtered group of parallel links.
      if (!declaration && this.index.groups.get(focus).length===1) peer=rows[at].peer;
      const moved=this.page!==page;
      if (!step && (moved || this.selected!==key || this.path || this.memberMatch ||
          peer!==this.adjacentFilter?.peer || declaration!==this.adjacentFilter?.declaration ||
          kind!==this.adjacentFilter?.kind || query!==this.adjacentFilter?.query)) {
        this.remember(this.back);this.forward=[];
      }
      this.adjacentFilter={key,page,kind,query,peer,at,total:rows.length,declaration};
      if (!step) this.adjacentWalk=rows.length>1?adjacentWalk(this,rows):undefined;
      this.showAdjacent(rows[at],{step});
    }

    // Source rows use the declaring type's page. The same incoming wire
    // can be on a different page when reading from the target type.
    followAdjacent(key,origin) {
      const walk=this.adjacentWalk;
      if (!walk) return false;
      const at=walk.position(key);
      if (at<0) return false;
      this.showAdjacent(walk.rows[at],{origin});
      return true;
    }

    showAdjacent({page,key,edge},{step,origin}) {
      const moved=this.page!==page;
      const pair=moved && this.retainedPair(this.focus,page);
      this.page=page;this.selected=key;
      if (moved) {
        if (edge.member!==undefined) this.followMemberPage(edge.from,edge.member,true);
        this.render(pair);
      } else {
        this.revealField(edge,true);
        if (!origin && !step) this.controls();
        this.highlight();
      }
      const label=this.grid.querySelector('button[data-uml-edge].picked');
      const field=this.grid.querySelector('.uml-evidence');
      if (origin!=='source') {
        const control=step && this.foot.querySelector('[data-link-step="'+step+'"]');
        (control || (origin==='field'?field:label)).focus({preventScroll:true});
      }
      if (this.adjacentFilter?.declaration && !origin) {
        this.locator.prefer('wire');
        this.revealInCanvas(label,label);
      } else this.revealInCanvas(label,field);
    }

    syncAdjacentWalk() {
      const walk=this.adjacentWalk;
      if (!walk) return;
      let {at}=this.adjacentFilter;
      if (walk.rows[at].key!==this.selected) {
        at=walk.position(this.selected);
        if (at<0) {
          this.adjacentWalk=this.adjacentFilter=undefined;
          this.relationshipControls();
          return;
        }
        this.adjacentFilter={...this.adjacentFilter,at,key:this.selected,page:this.page};
      }
      walk.update(at);
    }

    clearMemberMatch() {
      if (!this.memberMatch) return;
      this.memberMatch=undefined;
      const walk=this.grid.querySelector('.uml-member-walk');
      if (walk) {walk.remove();this.drawWires();}
      for (const item of this.grid.querySelectorAll('.uml-member-hit')) item.classList.remove('uml-member-hit');
    }

    stepMember(delta) {
      const match=this.memberMatch;
      if (!match || this.stale) return;
      const at=(match.at+delta+match.rows.length)%match.rows.length;
      this.locateMember(match.rows[at],{...match,at},{direction:delta});
    }

    followMemberMatch(key,origin) {
      const match=this.memberMatch;
      if (!match || match.rows.length<2 || !this.openCards.has(match.id)) return false;
      const {rows,id}=match;
      const member=this.memberIndex(this.index.nodes.get(id),key);
      if (member===undefined) return false;
      let at=firstMember(rows,member);
      if (rows[at]?.member!==member) return false;
      if (key.startsWith('edge:')) {
        while (rows[at]?.member===member && rows[at].key!==key) at++;
        if (rows[at]?.key!==key) return false;
      } else if (rows[match.at].member===member) at=match.at;
      else if (rows[at+1]?.member===member) return false; // A shared field cannot identify a wire.
      this.locateMember(rows[at],{...match,at},{origin});
      return true;
    }

    syncMemberMatch() {
      const match=this.memberMatch;
      if (!match) return;
      const {id,rows,at,query,linked}=match;
      if (rows[at].key!==this.selected) {this.clearMemberMatch();return;}
      if (rows.length<2) return;
      const pages=this.grid.querySelector('[data-owner="'+CSS.escape(id)+'"] .uml-member-pages');
      if (!pages) return;
      // Rows are in declaration order. Find the first visible match once,
      // then mark only the small window of fields on the current card.
      const start=this.openCards.get(id);
      let lo=firstMember(rows,start);
      for (const field of pages.parentElement.querySelectorAll('[data-member-index]')) {
        const index=Number(field.dataset.memberIndex);
        while (rows[lo]?.member<index) lo++;
        field.classList.toggle('uml-member-hit',rows[lo]?.member===index);
      }
      let walk=pages.parentElement.querySelector('.uml-member-walk');
      if (!walk) {
        const prev=this.action('chevron-left',this.t('上一处匹配','Previous match'),()=>this.stepMember(-1));
        const next=this.action('chevron-right',this.t('下一处匹配','Next match'),()=>this.stepMember(1));
        prev.dataset.matchStep='-1';next.dataset.matchStep='1';
        const count=el('output','');
        count.setAttribute('aria-live','polite');
        const close=button('×',()=>{
          this.clearMemberMatch();
          pages.querySelector('.uml-member-find').focus({preventScroll:true});
        });
        close.title=this.t('结束匹配导航','End match navigation');
        close.setAttribute('aria-label',close.title);
        const reopen=button(count,()=>this.findMember(this.index.nodes.get(id)),'uml-match-find');
        reopen.setAttribute('aria-haspopup','dialog');
        walk=el('div','uml-member-walk',prev,reopen,next,close);
        pages.after(walk);
        this.drawWires();
      }
      const count=walk.querySelector('output');
      const label=linked?this.t('关系','Links'):this.t('匹配','Matches');
      count.textContent=label+' '+(at+1)+' / '+rows.length;
      const reopen=walk.querySelector('.uml-match-find');
      reopen.title=[this.t('查找成员','Find member'),query,rows[at].name].filter(Boolean).join(' · ');
      reopen.setAttribute('aria-label',count.textContent+' · '+reopen.title);
    }

    locateMember(row,match,{direction,origin}={}) {
      const continuing=direction || origin;
      if (!continuing && !(match?.rows.length>1) && row.edgeIndex!==undefined && this.pathBar?.select(row.edgeIndex)) {
        this.memberMatch=match;
        this.showPathLink(row.edgeIndex);
        this.locator.prefer('source');
        return;
      }
      const node=this.index.nodes.get(row.focus);
      const owner='[data-owner="'+CSS.escape(node.id)+'"]';
      let card=this.grid.querySelector(owner);
      const visible=row.edgeIndex===undefined || this.grid.querySelector('button[data-uml-edge="'+row.edgeIndex+'"]');
      const start=this.memberPage(row.member,node.id).start;
      const moved=this.openCards.get(node.id)!==start;
      // One history entry per search, regardless of the number of matches
      // visited. Reusing rows also preserves same-line parallel relations.
      if (!continuing && (moved || this.selected!==row.key || this.memberMatch?.query!==match?.query ||
          this.memberMatch?.linked!==match?.linked)) {
        this.remember(this.back);this.forward=[];
      }
      this.memberMatch=match;
      if (!card || !visible) {
        this.reveal(row,false,this.memberFocus(row));
        card=this.grid.querySelector(owner);
      } else {
        this.selected=row.key;
        if (moved) {
          this.openCards.set(node.id,start);
          this.members(card,node);this.drawWires();
        }
        if (!continuing) this.controls();
        this.highlight();
      }
      const field=card.querySelector('[data-member-index="'+row.member+'"]');
      const step=direction && card.querySelector('[data-match-step="'+direction+'"]');
      const label=this.grid.querySelector('button[data-uml-edge].picked');
      if (origin!=='source') (step || (origin==='wire'?label:field)).focus({preventScroll:true});
      if (!origin) this.locator.prefer('source');
      this.revealInCanvas(step || label || field,field);
    }

    action(iconName,title,click) {
      const item=button(ThreadStudioUI.toolIcon(iconName),click);item.title=title;item.setAttribute('aria-label',title);return item;
    }

    mountToolbar() {
      const {t,picker}=this;
      picker.dataset.umlFocus='';
      const find=button('',()=>{
        this.finder??=finder(this);
        this.finder.open(this.ambiguous);
      },'uml-find');
      this.find=find;
      find.setAttribute('aria-haspopup','dialog');
      this.previousType=this.action('chevron-left','',()=>this.revisit(this.back));
      this.nextType=this.action('chevron-right','',()=>this.revisit(this.forward));
      this.previousType.className='uml-back';this.nextType.className='uml-forward';
      this.history=this.action('chevron-down',t('类图阅读记录','Diagram history'),()=>showHistory(this));
      this.history.className='uml-history';
      this.history.setAttribute('aria-haspopup','dialog');
      const history=el('div','uml-type-nav',this.previousType,this.nextType,this.history,picker,find);
      this.center=this.action('target','',()=>this.centerSelection());
      this.percent=el('output','',Math.round(this.scale*100)+'%');
      const tools=el('div','uml-zoom',
        this.action('zoom-out',t('缩小','Zoom out'),()=>this.zoom(this.scale-.15)),this.percent,
        this.action('zoom-in',t('放大','Zoom in'),()=>this.zoom(this.scale+.15)),this.center);
      const children=[history,tools];
      if (this.export) {
        const item=button(t('导出 PlantUML…','Export PlantUML…'),()=>{if (!this.stale) this.export();});
        item.dataset.command='export-class-diagram';this.exportButton=item;children.push(item);
      }
      this.toolbar.replaceChildren(...children);
    }

    controls() {
      const {t,picker}=this;
      // Moving the select between detached toolbars makes Chromium lay out
      // every type option again at each hop, even on an unrelated path.
      if (!this.toolbar.contains(picker)) this.mountToolbar();
      picker.value=this.focus;
      const step=(item,from,title)=>{
        const id=from.at(-1)?.focus,next=this.index.labels.get(id);
        if (id===this.focus) title=from===this.back?t('返回上一位置','Back to previous location'):t('前进到下一位置','Forward to next location');
        item.title=next?title+' · '+next:title;
        item.setAttribute('aria-label',item.title);item.disabled=!next;
      };
      step(this.previousType,this.back,t('返回上一个类型','Back to previous type'));
      step(this.nextType,this.forward,t('前进到下一个类型','Forward to next type'));
      this.history.hidden=this.back.length+this.forward.length<2;
      this.history.disabled=this.stale;
      this.showCandidates();this.find.disabled=this.stale;
      this.percent.textContent=Math.round(this.scale*100)+'%';
      if (this.exportButton) this.exportButton.disabled=this.stale;
      if (this.path && !this.pathBar) {
        this.pathBar=pathBar(this,this.path.steps);
        this.toolbar.after(this.pathBar.root);
      }
      this.relationshipControls();
    }

    // Reuse the existing pair only if both cards still have the same
    // expansion state. A history entry may predate a collapse or expand.
    retainedPair(focus,page,open=this.openCards) {
      if (focus!==this.focus) return;
      const pages=relationshipPages(this.index,focus),from=pages[this.page],to=pages[page];
      if (!from?.total || !to?.total) return;
      const other=from.groups[0][0];
      if (other!==to.groups[0][0]) return;
      if (open!==this.openCards && [focus,other].some(id=>open.has(id)!==this.openCards.has(id))) return;
      return this.connections[0];
    }

    relationshipControls() {
      const {t}=this;
      const pages=relationshipPages(this.index,this.focus),last=Math.max(0,pages.length-1);
      this.page=Math.min(this.page,last);
      const notes=[];
      const current=pages[this.page];
      if (this.adjacentWalk) {
        if (this.adjacentWalk.seek) notes.push(this.adjacentWalk.seek.root);
        notes.push(this.adjacentWalk.bar);
      } else if (last) {
        const range=current.total?t('关系','Links')+' '+(current.start+1)+'–'+(current.start+current.count)+' / '+current.total+' · ':'';
        const text=range+(this.page+1)+' / '+(last+1);
        const find=button(text,()=>this.openLocal({adjacent:adjacentRows(this)}),'uml-adjacent-find');
        find.title=t('查找相邻关系','Find adjacent relationships');
        find.setAttribute('aria-label',find.title+' · '+text);
        find.setAttribute('aria-haspopup','dialog');find.disabled=this.stale;
        const move=(page,selector)=>{
          this.endPath();
          const next=pages[page];
          const pair=this.retainedPair(this.focus,page);
          this.page=page;
          if (current.total || next.total) this.selected=undefined;
          this.alignGroupMembers(next);
          if (!pair) this.canvas.scrollTo(0,0);
          this.render(pair);
          if (pair) this.revealGroup();
          const active=this.foot.querySelector(selector) || this.foot.querySelector('button:enabled');
          active?.focus({preventScroll:true});
        };
        const seek=relationshipSeek(this,pages.length,t('定位关系组','Go to relationship group'),
          at=>groupCaption(this.index,pages[at]),at=>move(at,'.uml-relationship-seek input'));
        if (seek) {seek.update(this.page);notes.push(seek.root);}
        const prev=this.action('chevron-left',t('上一组关系','Previous relationships'),()=>move(this.page-1,'button:first-of-type:enabled'));
        const next=this.action('chevron-right',t('下一组关系','Next relationships'),()=>move(this.page+1,'button:last-of-type:enabled'));
        prev.disabled=!this.page;next.disabled=this.page===last;
        notes.push(prev,find,next);
      }
      const omitted=Object.values(this.diagram.omitted||{}).some(Boolean);
      if (omitted) notes.push(el('small','',t('已达到分析数量上限。','Diagram analysis limit reached.')));
      if (this.diagram.ambiguous) notes.push(el('small','',t('未连线的歧义引用','Ambiguous references without edges')+' · '+this.diagram.ambiguous));
      this.foot.replaceChildren(...notes);this.foot.hidden=!notes.length;
    }

    revealField(edge,expand=false) {
      if (edge?.member===undefined) return;
      const owner=this.index.nodes.get(edge.from);
      const card=this.grid.querySelector('[data-owner="'+CSS.escape(owner.id)+'"]');
      const compact=relationshipPages(this.index,this.focus)[this.page]?.total;
      if (card && (expand || compact || owner.members?.length>autoExpandLimit) && !card.querySelector('[data-member-index="'+edge.member+'"]')) {
        this.followMemberPage(owner.id,edge.member,expand);
        this.members(card,owner);this.drawWires();
      }
    }

    pick(key,line,file,origin=key.startsWith('edge:')?'wire':'field') {
      if (this.stale) return;
      if (this.ambiguous) this.showCandidates();
      const followed=this.followMemberMatch(key,origin) || this.followAdjacent(key,origin) || this.followPath(key,origin);
      const match=!followed && this.memberMatch?.rows[this.memberMatch.at];
      if (match && key===match.focus+':member:'+match.member) key=match.key;
      const edge=key.startsWith('edge:') ? this.diagram.edges[Number(key.slice(5))] : undefined;
      if (!followed) {
        this.selected=key;
        this.revealField(edge);
        this.highlight();
      }
      this.locator.prefer(origin==='wire'?'wire':'source');
      this.onLine(line,file,edge && edge.line===line?edge.column:undefined);
    }

    // Work only with the visible fan (at most six wires), including
    // every candidate of a shared declaration. Never pick a source line.
    traceRelationship(item) {
      this.preview=item;
      const id=item?.dataset.portEdge ?? item?.dataset.fieldEdge ?? item?.dataset.inlineEdge;
      const links=item && !this.stale ? this.connections.filter(link=>
        link.label.dataset.pick===item.dataset.pick || id===String(link.index) || declares(item,link.edge)) : [];
      this.grid.classList.toggle('uml-previewing',links.length>0);
      if (!links.length) {
        const chosen=this.connections.find(link=>link.label.dataset.pick===this.selected);
        if (chosen) links.push(chosen);
      }
      for (const node of this.traced) node.classList.remove('uml-traced');
      this.traced.clear();
      for (const link of links) {
        const {edge,focusCard,target,label,stroke}=link;
        const owner=edge.from===this.focus?focusCard:target;
        const field=edge.member!==undefined?declarationPort(owner,link):
          [...owner.querySelectorAll('[data-uml-member]')].find(node=>declares(node,edge));
        const choice=owner.querySelector('[data-field-edge="'+link.index+'"]');
        const mark=links.length===1 || label.dataset.pick===this.selected;
        const name=mark && field?.querySelector('[data-inline-edge="'+link.index+'"]');
        for (const node of [focusCard,target,label,field,stroke,choice,name]) if (node) this.traced.add(node);
      }
      for (const node of this.traced) node.classList.add('uml-traced');
    }

    highlight() {
      const key=this.selected;
      const title=key && !this.stale?this.t('定位当前选中项','Center selection'):this.t('定位当前类型','Center current type');
      this.center.title=title;this.center.setAttribute('aria-label',title);
      this.syncMemberMatch();
      this.syncAdjacentWalk();
      if (this.pathBar && !this.pathBar.select(key?.startsWith('edge:')?Number(key.slice(5)):undefined)) this.endPath();
      const edge=key?.startsWith('edge:') ? this.diagram.edges[Number(key.slice(5))] : undefined;
      for (const item of this.grid.querySelectorAll('[data-pick]')) {
        const picked=item.dataset.pick===key;
        item.classList.toggle('picked',picked);
        item.classList.toggle('uml-evidence',declares(item,edge));
        if (item.tagName==='BUTTON') {
          item.setAttribute('aria-pressed',String(picked));
          const match=this.adjacentWalk?.position(item.dataset.pick) ?? this.pathBar?.edgeFor(item.dataset.pick);
          item.classList.toggle('uml-link-hit',match>=0);
        }
      }
      for (const choice of this.grid.querySelectorAll('[data-field-edge]')) {
        choice.setAttribute('aria-pressed',String(key==='edge:'+choice.dataset.fieldEdge));
      }
      this.traceRelationship();this.locator.update();
    }

    link(text,kind,value,line,key,conditional,file,label=text) {
      const role=kind==='Type'?'type':'member';
      const item=button(ThreadStudioUI.codeLabel('span','',label,file || this.uri,role),event=>{
        const jump=event.target.closest('[data-field-jump]');
        if (jump) {
          if (this.stale || !this.grid.contains(jump)) return;
          const id=Number(jump.dataset.fieldJump);
          this.locateFieldWire(id,Number(jump.dataset.fieldPage)-this.page,event);
          const edge=this.diagram.edges[id];
          this.onLine(edge.line ?? line,file,edge.column);
          return;
        }
        const id=event.target.closest('[data-inline-edge]')?.dataset.inlineEdge;
        if (id===undefined) this.pick(key,line,file);
        else this.pick('edge:'+id,this.diagram.edges[id].line ?? line,file,'field');
      });
      item.dataset['uml'+kind]=value;item.dataset.line=line;item.dataset.pick=key;
      item.dataset.sourceFile=file || this.uri;
      item.classList.toggle('picked',this.selected===key);
      item.setAttribute('aria-pressed',String(this.selected===key));item.disabled=this.stale;
      const evidence=this.t('源码第 ','Source line ')+line;
      item.title=(conditional?this.t('条件编译','Conditional')+' · ':'')+text+' · '+evidence;
      if (conditional) item.append(el('small','uml-conditional',this.t('条件','if')));
      return item;
    }

    showCandidates(rows,line) {
      const t=this.t;
      this.ambiguous=rows?{rows,line}:undefined;
      this.find.textContent=t('查找','Find')+(rows?' · '+rows.length:'');
      this.find.title=rows?t('选择同一行的声明','Choose a declaration on this line')+' · L'+line:
        t('在类图中查找','Find in class diagram');
    }

    // Never open source again or move editor focus in response to a cursor.
    follow_line(line,file,column) {
      if (!this.index || this.stale) return false;
      this.index.lines??=sourceIndex(this);
      const rows=this.index.lines.get(file)?.get(line);
      const exact=rows?.length>1?fieldAtColumn(rows,line,column):undefined;
      const row=exact ?? (rows?.length===1?rows[0]:rows?.find(item=>item.key===this.selected));
      if (row?.key!==this.selected) this.closeHistory();
      if (!row) {
        if (this.ambiguous?.rows!==rows) this.showCandidates(rows,line);
        if (this.selected) {this.selected=undefined;this.highlight();}
        return false;
      }
      if (this.ambiguous) this.showCandidates();
      if (this.followAdjacent(row.key,'source') || this.followPath(row.key,'source') ||
          (row.key!==this.selected && this.followMemberMatch(row.key,'source'))) {
        if (row.member!==undefined) this.locator.prefer('source');
        return true;
      }
      const visible=key=>this.grid.querySelector('button[data-pick="'+CSS.escape(key)+'"]');
      const member=row.member===undefined?undefined:row.focus+':member:'+row.member;
      if (!visible(row.key)) {
        this.reveal(row,true,member?this.memberFocus(row):row.focus);
      } else if (member && !visible(member)) {
        // A five-wire group can straddle two member pages. Keep both cards
        // and the selected wire mounted while revealing the declaration.
        if (row.key!==this.selected) {
          this.remember(this.back);this.forward=[];
          this.selected=row.key;this.controls();
        }
        this.revealField(this.diagram.edges[row.edgeIndex],true);
        this.highlight();
      } else if (row.key!==this.selected) {this.selected=row.key;this.highlight();}
      if (member) this.locator.prefer('source');
      this.revealInCanvas(visible(row.key),member && visible(member));
      return true;
    }

    revealGroup(fallback) {
      const first=this.connections[0].label,last=this.connections.at(-1).label;
      const fits=last.getBoundingClientRect().bottom-first.getBoundingClientRect().top<=this.canvas.clientHeight;
      if (fits) this.revealInCanvas(first,last);
      else this.revealInCanvas(fallback || this.connections[Math.floor(this.connections.length/2)].label);
    }

    // Keep the line label and the declaring field together if they fit. Pan
    // just the canvas, never the enclosing webview or source pane.
    revealInCanvas(label,field,center=false) {
      const canvas=this.canvas;
      if (!canvas.clientWidth || !canvas.clientHeight) return;
      const box=canvas.getBoundingClientRect(),wire=label.getBoundingClientRect();
      const target=field?.getBoundingClientRect() || wire;
      // Leave room for the sticky match controls when returning to a field
      // near the top of a tall card in a short split.
      const walk=field?.parentElement.querySelector('.uml-member-walk');
      if (walk) {
        const height=walk.getBoundingClientRect().height+canvas.clientTop;
        target.y-=height;
        target.height+=height;
      }
      const delta=(start,end,size)=>{
        const first=Math.min(target[start],wire[start]),last=Math.max(target[end],wire[end]);
        const left=last-first<=size?first:target[start],right=last-first<=size?last:target[end];
        if (center) return (left+right-size)/2-box[start];
        return Math.min(0,left-box[start])+Math.max(0,right-box[start]-size);
      };
      let dy=delta('top','bottom',canvas.clientHeight);
      // A click near the viewport edge can leave the receiving type out of
      // sight. Pan only as far as needed to include the complete group.
      if (!center && !walk && this.fieldFrame && label.hasAttribute('data-uml-edge')) {
        const {top,bottom}=this.fieldFrame;
        // The editor header can leave part of this scrollport outside the
        // webview. Keep the page stationary and use its visible intersection.
        const start=box.top+canvas.clientTop;
        const inset=Math.max(0,-start);
        const end=Math.min(canvas.clientHeight,window.innerHeight-start);
        const room=end-inset-(bottom-top);
        if (room>=0) {
          const pad=Math.min(6,room/2);
          const before=top-pad-inset,after=bottom+pad-end;
          dy=Math.min(0,before-canvas.scrollTop)+Math.max(0,after-canvas.scrollTop);
          // Allow the last rows to clear the fold. Keep this small tail for
          // Back and Forward on the same pair, including zoomed sheets.
          if (after>canvas.scrollHeight-canvas.clientHeight && end<canvas.clientHeight) {
            const extend=after+canvas.clientHeight-this.sheet.getBoundingClientRect().height;
            this.sheet.style.marginBottom=Math.ceil(extend/this.scale)+'px';
          }
        }
      }
      canvas.scrollBy(delta('left','right',canvas.clientWidth),dy);
    }

    memberIndex(node,key=this.selected) {
      const prefix=node.id+':member:';
      const edge=key?.startsWith('edge:')?this.diagram.edges[Number(key.slice(5))]:undefined;
      return key?.startsWith(prefix)?Number(key.slice(prefix.length)):
        edge?.from===node.id?edge.member:undefined;
    }

    // A dense group crossing a page break borrows space from the two
    // neighbouring pages. Keep all other boundaries fixed, with no gaps
    // or duplicate rows when paging back and forth across the window.
    memberPage(index,id) {
      const start=regularMemberStart(index),end=start+memberPageSize;
      const offset=this.memberWindows.get(id);
      if (offset===undefined) return {start,end};
      if (index<offset) return {start,end:Math.min(end,offset)};
      if (index>=offset+memberPageSize) return {start:Math.max(start,offset+memberPageSize),end};
      return {start:offset,end:offset+memberPageSize};
    }

    // Only a committed group jump moves an expanded card. Count the current
    // batch's wires at each end and retain the reader's page when tied.
    alignGroupMembers(page) {
      if (!page.total || !this.openCards.size) return;
      const [[other,links]]=page.groups;
      if (other===this.focus) return;
      for (const id of [this.focus,other]) {
        const members=this.index.nodes.get(id).members;
        if (!this.openCards.has(id) || !(members?.length>autoExpandLimit)) continue;
        const counts=new Map();
        let first=Infinity,last=-1;
        for (const {edge} of links) {
          if (edge.from!==id || !members[edge.member]) continue;
          first=Math.min(first,edge.member);
          last=Math.max(last,edge.member);
          const start=regularMemberStart(edge.member);
          counts.set(start,(counts.get(start) || 0)+1);
        }
        if (!counts.size) continue;
        this.memberWindows.delete(id);
        if (counts.size>1 && last-first<memberPageSize) {
          const middle=Math.floor((first+last+1-memberPageSize)/2);
          const start=Math.max(0,Math.min(middle,members.length-memberPageSize));
          this.memberWindows.set(id,start);
          this.openCards.set(id,start);
          continue;
        }
        let best=regularMemberStart(this.openCards.get(id));
        for (const [start,count] of counts) {
          if (count>(counts.get(best) || 0)) best=start;
        }
        this.openCards.set(id,best);
      }
    }

    followMemberPage(id,index,autoExpand=false) {
      if (this.index.nodes.get(id).members?.length>autoExpandLimit) {
        if (this.openCards.has(id)) this.openCards.set(id,this.memberPage(index,id).start);
      } else if (autoExpand && index>=compactMembers) {
        // A dense pair already moves the compact member window with the
        // selected wire. Only expand the whole card on explicit request.
        if (!relationshipPages(this.index,this.focus)[this.page]?.total) this.openCards.set(id,0);
      }
    }

    memberStart(node) {
      const index=this.memberIndex(node);
      const page=relationshipPages(this.index,this.focus)[this.page];
      if (page?.total) {
        const first=page.groups[0][1].find(({edge})=>edge.from===node.id && edge.member!==undefined);
        const start=first?.edge.member;
        if (start!==undefined && (index===undefined || (index>=start && index<start+compactMembers))) {
          return Math.min(start,node.members.length-compactMembers);
        }
      }
      if (!(index>=compactMembers)) return 0;
      return Math.min(index-Math.floor(compactMembers/2),node.members.length-compactMembers);
    }

    card(node) {
      const title=this.link(node.name,'Type',node.id,node.line,'type:'+node.id,node.conditional,node.file);
      const sub=el('small','uml-stereotype',node.kind);
      if (node.file) {
        const filename=fileName(node.file);
        const origin=el('span','uml-origin',filename);
        origin.title=node.file;
        sub.append(origin);
        title.title+=' · '+filename;
      }
      title.prepend(sub);
      const heading=el('div','uml-heading',title);
      if (node.id!==this.focus) {
        const pivot=this.action('type-hierarchy',this.t('聚焦此类型','Focus this type')+' · '+this.index.labels.get(node.id),event=>{
          this.visit(node.id,true);
          if (this.adjacentFilter) this.holdSelection(event);
        });
        pivot.dataset.umlPivot=node.id;
        heading.append(pivot);
      }
      const card=el('article','uml-card',heading);
      card.dataset.owner=node.id;
      card.classList.toggle('uml-focus',node.id===this.focus);
      this.members(card,node);
      return card;
    }

    // Relation batches and member pages have different boundaries. Keep
    // off-page declarations in source order, without pretending their wires
    // end at unrelated members. Only inspect the current batch (at most six).
    offPageFields(fields,node,start,end,links) {
      const earlier=[];
      for (const {edge,index} of links) {
        const {member}=edge;
        if (member>=start && member<end) continue;
        const name=edge.label || node.members[member].name;
        const jump=button((member<start?'↑ ':'↓ ')+name,()=>{
          if (this.stale || !this.grid.contains(jump)) return;
          this.locateMember({focus:node.id,member,edgeIndex:index,key:'edge:'+index});
        },'uml-off-page');
        jump.dataset.fieldPort=member;jump.dataset.portEdge=index;
        jump.disabled=this.stale;
        jump.title=this.t('定位声明','Locate declaration')+' · #'+(member+1)+' · '+name;
        jump.setAttribute('aria-label',jump.title);
        if (member<start) earlier.push(jump);
        else fields.append(jump);
      }
      fields.prepend(...earlier);
    }

    // A shared row still opens its source. An explicit field jump can
    // reveal a different type pair even when its page number is unchanged.
    locateFieldWire(index,step,event) {
      if (this.stale) return;
      const key='edge:'+index,edge=this.diagram.edges[index];
      const focus=fieldFocus(this.focus,edge),moved=step || focus!==this.focus;
      const followed=this.followMemberMatch(key,'wire') || this.followAdjacent(key,'wire') || this.followPath(key,'wire');
      if (!followed && (moved || this.selected!==key)) {
        this.remember(this.back);this.forward=[];
        this.selected=key;
        if (moved) {
          const pair=this.retainedPair(focus,this.page+step);
          this.focus=focus;
          this.page+=step;
          this.alignGroupMembers(relationshipPages(this.index,this.focus)[this.page]);
          this.followMemberPage(edge.from,edge.member);
          this.render(pair);
        } else {this.controls();this.highlight();}
      }
      this.holdSelection(event);
      this.locator.prefer('wire');
      const label=this.grid.querySelector('button[data-uml-edge="'+index+'"]');
      label.focus({preventScroll:true});
      this.revealInCanvas(label,label);
    }

    fieldChoices(links) {
      const row=el('div','uml-field-choices');
      row.setAttribute('role','group');
      row.setAttribute('aria-label',this.t('此声明的关系','Links from this declaration'));
      for (const {edge,index,step} of links) {
        const name=edge.label || this.index.labels.get(edge.to);
        const action=button(step<0?'‹ '+name:step>0?name+' ›':name,event=>{
          if (this.stale || !this.grid.contains(action)) return;
          this.locateFieldWire(index,step,event);
        });
        if (step) action.dataset.fieldStep=step;
        else action.dataset.fieldEdge=index;
        const title=step<0?this.t('上一组同声明字段','Previous field in this declaration'):
          step>0?this.t('下一组同声明字段','Next field in this declaration'):this.t('定位连线','Locate connection');
        action.title=title+' · '+name+' → '+this.index.labels.get(edge.to);
        action.setAttribute('aria-label',action.title);
        action.disabled=this.stale;
        row.append(action);
      }
      if (links.some(link=>link.step)) {
        const find=button(this.t('全部…','All…'),()=>{
          if (this.stale || !this.grid.contains(find)) return;
          this.openLocal({adjacent:declarationRows(this,fieldKey(links[0].edge))});
        },'uml-declaration-find');
        find.title=this.t('查找同声明字段','Find fields in this declaration');
        find.setAttribute('aria-label',find.title);
        find.setAttribute('aria-haspopup','dialog');
        find.disabled=this.stale;
        row.append(find);
      }
      return row;
    }

    // Only replace this card's fields. Keep its heading, the neighboring
    // cards, path and relationship labels mounted while the reader pages.
    members(card,node,previous) {
      const members=node.members||[], expanded=this.openCards.has(node.id);
      const large=members.length>autoExpandLimit;
      let start=0,end=members.length;
      if (expanded && large) {
        const bounds=this.memberPage(Math.min(this.openCards.get(node.id),members.length-1),node.id);
        start=bounds.start;
        end=Math.min(bounds.end,members.length);
      } else if (!expanded && members.length>compactMembers) {
        start=this.memberStart(node);
        end=start+compactMembers;
      }
      const range=(start+1)+'–'+end+' / '+members.length;
      const fields=document.createDocumentFragment();
      // Only members entering or leaving the visible group need their
      // inline links rebuilt. Other declarations keep their code spans.
      let retained;
      if (previous) {
        retained=new Map();
        for (const field of card.querySelectorAll('[data-member-index]')) {
          retained.set(Number(field.dataset.memberIndex),field);
        }
        for (const {edge} of previous) if (edge.from===node.id) retained.delete(edge.member);
      }
      const links=this.pageLinks.filter(({edge})=>edge.from===node.id && members[edge.member]);
      const shared=new Map();
      for (const link of links) {
        const id=link.edge.member;
        if (!shared.has(id)) shared.set(id,[]);
        shared.get(id).push(link);
      }
      const page=relationshipPages(this.index,this.focus)[this.page];
      const related=expanded?expandedFieldPages(this.index,node.id):undefined;
      for (const [link,step] of [[page?.before,-1],[page?.after,1]]) {
        if (link?.edge.from!==node.id) continue;
        const choices=shared.get(link.edge.member);
        if (step<0) choices?.unshift({...link,step});
        else choices?.push({...link,step});
      }
      for (let i=start;i<end;i++) {
        const member=members[i];
        const choices=shared.get(i);
        if (!choices && retained?.has(i)) {
          fields.append(retained.get(i));
          continue;
        }
        const key=node.id+':member:'+i;
        const remote=!choices && related?.has(i)?
          declarationLinks({index:this.index,focus:node.id,page:related.get(i)},key).links:undefined;
        const field=this.link(member.name,'Member',member.name,member.line,key,member.conditional,node.file,
          declarationLabel(this,member,choices,remote));
        field.dataset.memberIndex=String(i);
        fields.append(field);
        if (choices?.length>1) fields.append(this.fieldChoices(choices));
      }
      if (start || end<members.length) this.offPageFields(fields,node,start,end,links);
      if (start && !expanded) fields.prepend(el('small','uml-range',range));
      if (members.length>compactMembers) {
        const collapse=this.t('收起成员','Collapse members');
        const expand=large?this.t('分段查看','Browse members')+' · '+members.length:
          this.t('展开其余成员','Show remaining members')+' · '+(members.length-compactMembers);
        const more=button(expanded?collapse:expand,()=>{
          const page=large?this.memberPage(this.memberIndex(node) ?? start,node.id).start:0;
          this.changeMembers(card,node,expanded?undefined:page);
        });
        more.dataset.more=node.id;more.setAttribute('aria-expanded',String(expanded));
        if (expanded && large) {
          const prev=this.action('chevron-left',this.t('上一页成员','Previous members'),()=>
            this.changeMembers(card,node,this.memberPage(start-1,node.id).start,'prev'));
          const next=this.action('chevron-right',this.t('下一页成员','Next members'),()=>this.changeMembers(card,node,end,'next'));
          prev.disabled=!start;next.disabled=end===members.length;
          prev.dataset.memberPage='prev';next.dataset.memberPage='next';
          const find=button(range,()=>this.findMember(node),'uml-member-find');
          find.title=this.t('查找成员','Find member')+' · '+this.index.labels.get(node.id);
          find.setAttribute('aria-label',find.title+' · '+range);
          find.setAttribute('aria-haspopup','dialog');find.setAttribute('aria-live','polite');find.disabled=this.stale;
          more.textContent='▴';more.title=collapse;
          more.setAttribute('aria-label',collapse);
          fields.prepend(el('div','uml-member-pages',prev,find,next,more));
        } else fields.append(more);
      }
      card.replaceChildren(card.firstElementChild,fields);
    }

    changeMembers(card,node,start,direction) {
      const top=card.getBoundingClientRect().top;
      if (start===undefined) {this.openCards.delete(node.id);this.memberWindows.delete(node.id);}
      else this.openCards.set(node.id,start);
      this.members(card,node);this.drawWires();this.highlight();
      this.canvas.scrollBy(0,card.getBoundingClientRect().top-top);
      const target=direction && card.querySelector('[data-member-page="'+direction+'"]:enabled');
      const button=target || card.querySelector('.uml-member-find:enabled,[data-more]');
      button.focus({preventScroll:true});
      this.revealInCanvas(button,card.querySelector('button.picked,.uml-evidence'));
    }

    groupRow([other,relations],row,focusCard,nodes,pair) {
      const self=other===this.focus;
      const target=self?focusCard:pair?.target || this.card(nodes.get(other));
      const lane=pair?.label.parentElement || el('div','uml-lane');
      if (pair) lane.replaceChildren();
      lane.style.setProperty('--uml-row',String(row));
      lane.classList.toggle('uml-self',self);
      for (const {edge,index} of relations) {
        const key='edge:'+index, name=edge.label || nodes.get(edge.to).name;
        const label=this.link(name,'Edge',String(index),edge.line,key,edge.conditional,nodes.get(edge.from).file);
        label.title=nodes.get(edge.from).name+' · '+this.terms[edge.kind]+' → '+nodes.get(edge.to).name+' · '+label.title;
        label.setAttribute('aria-label',label.title);
        label.dataset.direction=self?'self':edge.from===this.focus?'outgoing':'incoming';
        label.prepend(el('small','uml-kind',this.terms[edge.kind]));
        lane.append(label);
        this.connections.push({edge,index,label,focusCard,target,self,order:lane.children.length-1,total:relations.length});
      }
      if (!pair) this.grid.append(lane);
      if (!self) {
        target.style.setProperty('--uml-row',String(row));
        this.fans.set(target,this.connections.slice(-relations.length));
        if (!pair) this.grid.append(target);
      }
    }

    render(pair) {
      if (!pair) this.sheet.style.marginBottom='';
      this.holdWire=undefined;
      const active=this.grid.contains(document.activeElement) && document.activeElement.dataset.pick;
      // Moving retained rows to a fragment can briefly shrink both cards
      // and clamp scrollTop to zero. Start the next reveal where we were.
      const top=pair && this.canvas.scrollTop;
      const {nodes}=this.index;
      this.controls();
      if (!pair) this.grid.replaceChildren();
      this.connections=[];
      const previous=this.pageLinks;
      const page=relationshipPages(this.index,this.focus)[this.page];
      const visible=page?.groups || [];
      this.pageLinks=visible.flatMap(([,batch])=>batch)
        .filter(({edge})=>edge.to!==edge.from && Number.isInteger(edge.member))
        .sort((a,b)=>a.edge.member-b.edge.member || a.index-b.index);
      const focus=pair?.focusCard || this.card(nodes.get(this.focus));
      if (pair) {
        for (const card of this.fans.keys()) this.members(card,nodes.get(card.dataset.owner),previous);
      } else this.grid.append(focus);
      this.grid.style.setProperty('--uml-tracks',Math.max(0,(page?.count || 0)-1)*stackedPitch+'px');
      this.fans=new Map([[focus,this.connections]]);
      focus.style.setProperty('--uml-rows',String(Math.max(1,visible.length)));
      this.grid.classList.toggle('uml-single',!visible.length);
      visible.forEach((group,index)=>this.groupRow(group,index+1,focus,nodes,pair));
      // Keep type-only arrows separate even after a link to the last field.
      for (const [card,links] of this.fans) {
        card.style.setProperty('--uml-ports',String(links.length));
        const last=links.findLastIndex(({edge,self})=>!self && edge.from===card.dataset.owner && Number.isInteger(edge.member));
        if (last>=0) card.style.setProperty('--uml-tail',String(links.length-1-last));
        else card.style.removeProperty('--uml-tail');
      }
      if (!pair) {
        this.wires=svg('svg',{'class':'uml-wires','aria-hidden':'true'});
        this.grid.prepend(this.wires);
      }
      this.applyScale();this.highlight();
      if (top) this.canvas.scrollTop=top;
      if(active) [...this.grid.querySelectorAll('button[data-pick]')].find(b=>b.dataset.pick===active)?.focus({preventScroll:true});
    }

    drawWires() {
      this.fieldFrame=undefined;
      const first=this.connections[0];
      if (!first) {
        this.grid.classList.remove('uml-field-pair');
        return;
      }
      if (!this.wires?.isConnected) return;
      const dense=this.fans.size===2 && relationshipPages(this.index,this.focus)[this.page]?.total;
      const {from,to}=first.edge;
      const expanded=dense && this.openCards.has(from) &&
        this.connections.every(({edge})=>edge.from===from && Number.isInteger(edge.member));
      this.grid.classList.toggle('uml-field-pair',!!expanded && from===this.focus && !this.openCards.has(to));
      const rect=this.grid.getBoundingClientRect(),scale=this.scale;
      if (!rect.width) return;
      const style=getComputedStyle(this.grid);
      const stacked=style.getPropertyValue('--uml-stacked').trim()==='1';
      const side=style.getPropertyValue('--uml-side-lane').trim()==='1';
      const sizes=new Map();
      const dims=element=>{
        if (sizes.has(element)) return sizes.get(element);
        const box=element.getBoundingClientRect();
        const size={x:(box.left-rect.left)/scale,y:(box.top-rect.top)/scale,w:box.width/scale,h:box.height/scale};
        sizes.set(element,size);
        return size;
      };
      const defs=svg('defs',{});
      const ink='context-stroke',paper='var(--vscode-editor-background,Canvas)';
      for (const kind of ['composition','inheritance','association']) defs.append(marker(this.diagramId+kind,kind,ink,paper));
      const paths=document.createDocumentFragment();
      const ports=this.fieldPorts(dims);
      if (dense) this.alignDeclarations(dims,ports,expanded,stacked,side);
      // Reuse the measured rows and post-alignment offsets. Cache just
      // two canvas coordinates for the visible group, not its DOM nodes.
      if (!stacked && this.grid.classList.contains('uml-field-pair')) {
        const fields=ports.get(first.focusCard).rows;
        const boxes=[dims(first.label.parentElement),dims(first.target),...Array.from(fields.keys(),dims)];
        this.fieldFrame={top:Math.min(...boxes.map(box=>box.y))*scale,
          bottom:Math.max(...boxes.map(box=>box.y+box.h))*scale};
      }
      this.connections.forEach((connection,i)=>this.wire(connection,dims,i,stacked,paths,ports,side));
      this.wires.replaceChildren(defs,paths);
    }

    // Center a single fan on its declarations, not on the full height of
    // an expanded card. In a stack only the second card shares the lane.
    alignDeclarations(dims,ports,expanded,stacked,side) {
      const {focusCard,target,edge,label}=this.connections[0];
      const lane=label.parentElement,owner=edge.from===this.focus?focusCard:target;
      const align=expanded && (!stacked || owner===target);
      if (!align && !lane.style.top && !focusCard.style.top && !target.style.top) return;
      const shift=node=>Number.parseFloat(node.style.top) || 0;
      const {y,h}=dims(owner),start=y-shift(owner);
      const {positions}=ports.get(owner);
      const center=(positions[0]+positions.at(-1))/2-shift(owner);
      // Shift the peer with the lane. At the last fields the peer can
      // extend below the owner instead of pushing the labels away.
      let laneOffset=0;
      for (const node of [lane,focusCard,target]) {
        const box=dims(node),old=shift(node);
        let offset=0;
        if (side && node===target) offset=laneOffset;
        else if (align && node!==owner && (!stacked || node===lane) && h>box.h) {
          const top=Math.max(start,Math.min(center-box.h/2,start+h-box.h));
          offset=Math.round(top-(box.y-old));
        }
        if (node===lane) laneOffset=offset;
        if (offset===old) continue;
        // Use the same shift for the cached geometry so routing does not
        // force another layout between moving the lane and drawing wires.
        node.style.top=offset?offset+'px':'';
        const delta=offset-old;
        box.y+=delta;
        if (node===lane) {
          for (const link of this.connections) dims(link.label).y+=delta;
        } else {
          const side=ports.get(node);
          side.positions=side.positions.map(value=>value+delta);
        }
      }
    }

    // Each side of a card has its own fan. Reserve the declaration rows
    // first and distribute type-only ends between their nearest anchors.
    fieldPorts(dims) {
      const focus=this.connections[0].focusCard,ports=new Map();
      for (const [card,links] of this.fans) {
        const {y,h}=dims(card),rows=new Map(),positions=[];
        const labels=links.map(link=>dims(link.label));
        // All elbows on one side use the same gutter, independent of the
        // varying label widths. Ordered rows then keep their bend order.
        const gutter=card===focus?Math.min(...labels.map(box=>box.x)):Math.max(...labels.map(box=>box.x+box.w));
        links.forEach((link,i)=>{
          if (link.self || link.edge.from!==card.dataset.owner || !Number.isInteger(link.edge.member)) return;
          const field=declarationPort(card,link);
          if (!field) return;
          if (!rows.has(field)) rows.set(field,[]);
          rows.get(field).push(i);
        });
        for (const [field,indices] of rows) {
          const box=dims(field);
          indices.forEach((i,j)=>{positions[i]=box.y+box.h*(j+1)/(indices.length+1);});
        }
        let previous=-1,top=y+10;
        for (let i=0;i<=links.length;i++) {
          const bottom=i===links.length?y+h-10:positions[i];
          if (bottom===undefined) continue;
          for (let j=previous+1;j<i;j++) positions[j]=top+(bottom-top)*(j-previous)/(i-previous);
          previous=i;top=bottom;
        }
        ports.set(card,{positions,gutter,rows});
      }
      return ports;
    }

    wire({edge,index,label,focusCard,target,self,order,total},dims,slot,stacked,paths,ports,side) {
      const a=dims(focusCard),b=dims(target),mid=dims(label);
      const forward=edge.from===this.focus;
      const left=ports.get(focusCard),right=ports.get(target);
      const sy=left.positions[slot];
      const ey=self?Math.min(a.y+a.h-3,sy+12):right.positions[order];
      const lx=a.x+a.w,rx=self?lx:b.x,cy=mid.y+mid.h/2;
      // Keep long vertical segments on separate tracks so parallel relations never read as a shared bus.
      const lane=(this.connections.length-slot)/(this.connections.length+1);
      // Reverse the bend order above the receiving port. Otherwise a fan
      // of parallel links crosses itself just before reaching an empty card.
      const turn=stacked?undefined:lx+(left.gutter-lx)*(.18+.64*(sy<cy?lane:1-lane));
      const track=(ey>cy?total-order:order+1)/(total+1);
      const other=self?mid.x+mid.w+16:right.gutter+(rx-right.gutter-(stacked?13:0))*(.2+.6*track);
      let points;
      if (side) {
        // The top label takes the outer track to the bottom port. Keeping
        // that reverse order nests the returns without crossing one another.
        const reverse=total-1-order;
        const elbow=lx+14+(sy<cy?reverse:order)*stackedPitch;
        const end=b.x+b.w,outer=end+14+reverse*stackedPitch;
        const port=right.positions[reverse];
        points=[[lx,sy],[elbow,sy],[elbow,cy],[outer,cy],[outer,port],[end,port]];
      } else if (stacked) {
        // Fold the fan below the focus card in reverse bend order. The
        // top field takes the outside turn and the nearest label, so
        // parallel links never cross on the way into the label column.
        const offset=(this.connections.length-1-slot)*stackedPitch;
        const x=a.x-4+offset,turn=lx+16+offset;
        const bottom=a.y+a.h,bend=bottom+12+offset;
        points=[[lx,sy],[turn,sy],[turn,bend],[x,bend],[x,cy]];
        if (self) {
          const right=lx+18+this.connections.length*stackedPitch+4*lane;
          points.push([right,cy],[right,bottom+9],[lx-10,bottom+9],[lx-10,bottom]);
        } else points.push([other,cy],[other,ey],[rx,ey]);
      } else {
        points=self?[[lx,sy],[turn,sy],[turn,cy],[other,cy],[other,ey],[lx,ey]]:
          [[lx,sy],[turn,sy],[turn,cy],[other,cy],[other,ey],[rx,ey]];
      }
      if (!forward) points.reverse();
      const d=points.map(([x,y],i)=>(i?'L':'M')+x.toFixed(1)+' '+y.toFixed(1)).join(' ');
      const path=svg('path',{d,'class':'uml-wire'+(edge.conditional?' conditional':'')});
      const link=this.connections[slot];
      this.traced.delete(link.stroke);
      link.stroke=path;
      if (this.traced.has(label)) {
        this.traced.add(path);
        path.classList.add('uml-traced');
      }
      path.setAttribute(edge.kind==='composition'?'marker-start':'marker-end','url(#'+this.diagramId+edge.kind+')');
      const hit=svg('path',{d,'class':'uml-hit','data-uml-edge':index,'data-line':edge.line,'data-pick':'edge:'+index});
      hit.classList.toggle('picked',this.selected==='edge:'+index);
      const title=svg('title',{});title.textContent=label.title;hit.append(title);
      if (!this.stale) hit.addEventListener('click',()=>this.pick('edge:'+index,edge.line,this.index.nodes.get(edge.from).file));
      paths.append(path,hit);
    }
  }

  return {mount:options=>new ClassDiagram(options)};
})();
