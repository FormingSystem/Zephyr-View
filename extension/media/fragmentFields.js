'use strict';
// Locate assignments in the input itself. Zephyr evaluates dependencies on configure.
const fragmentFields=(()=>{
  let filter='',chosen='',context='';
  function scan(text,kind){
    if(kind==='kconfig')return kconfigFields.assignments(text);
    return deviceTreeDraft.statusFields(text);
  }
  function render(file,text,catalog,editable=true){
    if(file.file!==context){context=file.file;chosen='';filter='';}
    const k=file.kind==='kconfig',values=scan(text,file.kind);
    const byName=new Map((catalog?.items||[]).map(item=>[item.name,item]));
    const names=new Set(values.map(o=>o.key));
    if(k)for(const key of byName.keys())names.add(key);
    const query=filter.trim().toLowerCase();
    const terms=[...names].filter(key=>[key,byName.get(key)?.prompt,byName.get(key)?.menu]
      .some(term=>term&&fuzzy(term.toLowerCase(),query)));
    const name=terms.includes(chosen)?chosen:terms[0],current=values.find(o=>o.key===name),item=byName.get(name);
    const label=k?tr('搜索符号、提示或菜单','Search symbols, prompts or menus'):tr('筛选配置项','Filter settings');
    const select='<input type="search" class="input" id="field-search" aria-label="'+label+'" placeholder="'+label+'" value="'+esc(filter)+'">'+
      '<select id="field-name" aria-label="'+tr('配置项','Setting')+'">'+terms.map(n=>'<option value="'+esc(n)+'"'+(name===n?' selected':'')+'>'+
      esc([n,byName.get(n)?.prompt].filter(Boolean).join(' · '))+'</option>').join('')+'</select>';
    if(!name){
      const message=query ? tr('没有匹配项','No matches') : k ?
        tr('此片段没有显式赋值。配置目标后可浏览可用符号。','This fragment has no explicit assignments. Configure the target to browse available symbols.') :
        tr('此覆盖没有可编辑的 status 字面值。可在文件草稿中编辑源码。','No literal status assignments in this overlay. Edit its source in File draft.');
      return '<div class="fragment-fields">'+select+'<small role="status">'+message+'</small>'+
        (query?b(tr('清除筛选','Clear filter'),'field:clear','plain'):'')+'</div>';
    }
    const value=current?.value??'';
    const field=k?kconfigFields.control(item,current,values,byName):'<select id="field-value">'+[...new Set(['okay','disabled','reserved','fail',value])].map(v=>'<option '+(value===v?'selected':'')+'>'+esc(v)+'</option>').join('')+'</select>';
    const meta=item?'<small>'+esc([item.menu,item.type,item.range?.join(' … '),tr('构建值','Configured value')+' = '+item.value].filter(Boolean).join(' · '))+'</small>':'';
    const help=item?.help?'<details><summary>'+tr('符号帮助','Symbol help')+'</summary><p>'+esc(item.help)+'</p></details>':'';
    return '<div class="fragment-fields">'+select+meta+help+'<label>'+tr('草稿值','Draft value')+field+'</label><div class="actions">'+
      b(tr('加入草稿','Stage value'),'field:stage','','',!editable||(!item?.choice&&item?.allowed?.length<2))+
      (k&&current?b(tr('移除显式赋值','Remove assignment'),'field:remove','plain'):'')+'</div></div>';
  }
  function apply(file,text,name,value,remove,catalog){
    if(file.kind==='kconfig')return kconfigFields.apply(text,name,value,remove,catalog);
    const matches=scan(text,file.kind).filter(o=>o.key===name);
    if(matches.length>1)throw Error(tr('有重复赋值，请在文件草稿中核对。','Multiple assignments found. Review the file draft.'));
    const entry=matches[0];
    if(!entry)return text;
    return text.slice(0,entry.at)+value+text.slice(entry.at+entry.value.length);
  }
  return {render,apply,search(value){filter=value;},choose(value){chosen=value;}};
})();
