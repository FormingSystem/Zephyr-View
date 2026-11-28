'use strict';

globalThis.ZephyrSourceTypeForm = (() => {
  const {el,button,select}=ThreadStudioUI;
  const field=(label,control)=>el('label','vp-field',el('span','',label),control);

  function input(label,placeholder='') {
    const control=el('input');
    control.setAttribute('aria-label',label);
    control.spellcheck=false;
    control.placeholder=placeholder;
    return control;
  }

  /** Keep each declaration kind's inputs alive while switching kinds or browsing another file. */
  class declaration_form {
    constructor(t,submit,back) {
      this.t=t;
      this.rows={enum:[],struct:[]};
      this.kinds=select(t('声明种类','Declaration kind'),[['enum','enum'],['struct','struct'],['alias','typedef']],
        'enum',()=>this.show_kind());
      this.name=input(t('类型名','Type name'),'sample_state');
      this.target=el('output','zv-symbol-path');
      this.fields=el('div','zv-declaration-members');
      this.alias=input(t('原类型','Underlying type'),'unsigned int');
      this.types=el('datalist');
      this.types.id='source-type-options-'+crypto.randomUUID();
      this.alias.setAttribute('list',this.types.id);
      this.alias_field=field(t('原类型','Underlying type'),this.alias);
      this.add=button(t('添加成员','Add member'),()=>this.add_row());
      this.status=el('p','zv-symbol-feedback');
      this.status.setAttribute('role','status');
      this.create=button(t('添加到文件','Insert into file'),()=>this.submit(submit));
      this.back=button(t('返回符号','Back to symbols'),back);
      const form=el('fieldset','zv-declaration-fields',el('legend','',t('新建源码类型','New source type')),
        this.target,el('div','vp-fields',field(t('声明种类','Declaration kind'),this.kinds),field(t('类型名','Type name'),this.name)),
        this.types,this.alias_field,this.fields,this.add);
      this.root=el('section','zv-declaration',form,this.status,el('div','vp-tools-group',this.back,this.create));
      this.form=form;
      form.addEventListener('input',()=>this.clear_resolved_error());
      this.show_kind();
    }

    show_kind() {
      const kind=this.kinds.value;
      this.alias_field.hidden=kind!=='alias';
      this.fields.hidden=this.add.hidden=kind==='alias';
      if (kind!=='alias') {
        this.fields.replaceChildren(...this.rows[kind].map(row=>row.node));
        if (!this.rows[kind].length) this.add_row(false);
        this.update_remove();
      }
      this.clear_resolved_error();
    }

    add_row(focus=true) {
      const kind=this.kinds.value, is_enum=kind==='enum',t=this.t;
      const name_label=t('成员名','Member name'),value_label=is_enum?t('值（可选）','Value (optional)'):t('字段类型','Field type');
      const name=input(name_label,is_enum?'STATE_READY':'count');
      const value=input(value_label,is_enum?'0':'unsigned int');
      if (!is_enum) value.setAttribute('list',this.types.id);
      const remove=button('×',()=>{
        const index=this.rows[kind].indexOf(row);
        this.rows[kind].splice(index,1);
        row.node.remove();
        this.update_remove();
        this.clear_resolved_error();
        (this.rows[kind][Math.min(index,this.rows[kind].length-1)]?.name || this.add).focus();
      });
      remove.title=t('移除成员','Remove member');remove.setAttribute('aria-label',remove.title);
      const row={name,value,remove,node:el('div','zv-declaration-row',field(name_label,name),field(value_label,value),remove)};
      this.rows[kind].push(row);
      this.fields.append(row.node);
      this.update_remove();
      if (focus) name.focus();
    }

    update_remove() {
      const rows=this.rows[this.kinds.value];
      for (const {remove} of rows) remove.disabled=rows.length===1;
    }

    set_file(file,version,names=[]) {
      this.file=file;
      this.version=version;
      this.target.textContent=file?.path || this.t('请选择目标文件。','Select a target file.');
      this.create.disabled=!file || !Number.isInteger(version);
      const choices=new Set(['unsigned int','int','char',file?.language==='cpp'?'bool':'_Bool','float',...names]);
      this.types.replaceChildren(...[...choices].map(option=>el('option','',option)));
    }

    submit(send) {
      const t=this.t,kind=this.kinds.value;
      const invalid=(control,reason)=>{this.feedback(reason,control);control.focus();};
      const name=this.name.value.trim();
      if (!name) return invalid(this.name,t('请填写类型名。','Enter a type name.'));
      const draft={kind,name};
      if (kind==='alias') {
        draft.target=this.alias.value.trim();
        if (!draft.target) return invalid(this.alias,t('请选择或输入原类型。','Choose or enter an underlying type.'));
      } else {
        const entries=[];
        for (const row of this.rows[kind]) {
          const member={name:row.name.value.trim()},value=row.value.value.trim();
          if (!member.name) return invalid(row.name,t('请填写成员名。','Enter a member name.'));
          if (kind==='struct' && !value) return invalid(row.value,t('请选择或输入字段类型。','Choose or enter a field type.'));
          if (kind==='struct') member.type=value;
          else if (value) member.value=value;
          entries.push(member);
        }
        if (kind==='enum') draft.members=entries;
        else draft.fields=entries;
      }
      this.feedback();
      send(draft);
    }

    pending(busy) {
      this.form.disabled=this.back.disabled=busy;
      this.create.disabled=busy || !this.file || !Number.isInteger(this.version);
    }

    clear_resolved_error() {
      const field=this.invalid_field;
      if (field && (field.value.trim() || !this.form.contains(field) || field.closest('[hidden]'))) this.feedback();
    }

    feedback(message='',field) {
      this.invalid_field?.removeAttribute('aria-invalid');
      this.invalid_field=field;
      field?.setAttribute('aria-invalid','true');
      this.status.textContent=message;
    }
  }
  return declaration_form;
})();
