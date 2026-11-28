'use strict';

const {mask}=require('./threadSource');

const keywords=new Set(('alignas alignof and and_eq asm atomic_cancel atomic_commit atomic_noexcept auto bitand bitor bool '+
  'break case catch char char8_t char16_t char32_t class compl concept const consteval constexpr constinit const_cast continue '+
  'co_await co_return co_yield decltype default delete do double dynamic_cast else enum explicit export extern false float for '+
  'friend goto if inline int long mutable namespace new noexcept not not_eq nullptr operator or or_eq private protected public '+
  'register reinterpret_cast requires restrict return short signed sizeof static static_assert static_cast struct switch '+
  'template this thread_local throw true try typedef typeid typename union unsigned using virtual void volatile wchar_t while '+
  'xor xor_eq _Alignas _Alignof _Atomic _BitInt _Bool _Complex _Decimal128 _Decimal32 _Decimal64 _Generic _Imaginary '+
  '_Noreturn _Static_assert _Thread_local typeof typeof_unqual').split(/\s+/));
const valid_name=value=>typeof value==='string' && value.length<=128 && /^[A-Za-z_]\w*$/.test(value) && !keywords.has(value);
const primitives=/^(?:void|bool|_Bool|float|double|long double|(?:signed |unsigned )?(?:char|short(?: int)?|int|long(?: long)?(?: int)?)|signed|unsigned|wchar_t|char8_t|char16_t|char32_t)$/;

function type_spelling(value,cpp) {
  if (typeof value!=='string' || value.length>180 || /[\r\n]/.test(value)) return;
  const match=/^\s*((?:(?:const|volatile)\s+)*)(([A-Za-z_]\w*)(?:(?:\s+|::)[A-Za-z_]\w*)*)((?:\s*\*(?:\s+(?:const|volatile)\b)*)*)\s*$/.exec(value);
  if (!match) return;
  const base=match[2].trim().replace(/\s+/g,' ');
  const qualified=name=>name.split('::').every(valid_name) && (cpp || !name.includes('::'));
  const tagged=/^(struct|enum|class|union) (\S+)$/.exec(base);
  if (!primitives.test(base) && !qualified(base) && !(tagged && (cpp || tagged[1]!=='class') && qualified(tagged[2]))) return;
  return value.trim();
}

function declaration(form,cpp) {
  if (!form || !valid_name(form.name)) return;
  const {name,kind}=form;
  if (kind==='alias') {
    const type=type_spelling(form.target,cpp);
    if (type && type!==name) return {text:'typedef '+type+' '+name+';',names:[name]};
    return;
  }
  if (!['struct','enum'].includes(kind)) return;
  const parts=kind==='enum' ? form.members : form.fields;
  if (!Array.isArray(parts) || !parts.length || parts.length>256) return;
  const entries=[],names=new Set();
  for (const part of parts) {
    if (!part || !valid_name(part.name) || names.has(part.name)) return;
    names.add(part.name);
    if (kind==='enum') {
      const value=part.value;
      if (part.name===name || value!==undefined && value!=='' &&
          (typeof value!=='string' || !/^[+-]?(?:0[xX][a-fA-F0-9]+|0|[1-9]\d*)$/.test(value) || value.length>32)) return;
      entries.push(part.name+(value ? ' = '+value : '')+',');
    } else {
      const type=type_spelling(part.type,cpp);
      if (!type || /^(?:const\s+|volatile\s+)*void$/.test(type) || type===name) return;
      entries.push(type+' '+part.name+';');
    }
  }
  return {text:'typedef '+kind+' '+name+' {\n'+entries.map(e=>'    '+e).join('\n')+'\n} '+name+';',
    names:kind==='enum' ? [name,...names] : [name]};
}

/** Find the end of an outer include guard, also recognizing #if !defined and nested conditionals. */
function insertion_offset(source) {
  const blanked=mask(source),lines=blanked.split(/(?<=\n)/);
  let depth=0,guard,defined=false,start=0,guardEnd;
  for (const line of lines) {
    const content=line.trim(),directive=/^#\s*(\w+)\b(.*)/.exec(content);
    if (!content || /^#\s*pragma\s+once\s*$/.test(content)) {start+=line.length;continue;}
    if (guard===undefined) {
      const match=/^#\s*(?:ifndef\s+(\w+)|if\s*!\s*defined\s*(?:\(\s*(\w+)\s*\)|(\w+)))\s*$/.exec(content);
      guard=match ? match[1] || match[2] || match[3] : '';
    }
    if (directive) {
      const [_,name,arg]=directive;
      if (['if','ifdef','ifndef'].includes(name)) depth++;
      if (guard && depth===1 && name==='define' && arg.trim().split(/\s+/)[0]===guard) defined=true;
      if (name==='endif') {
        if (!depth) return;
        if (--depth===0 && defined && guardEnd===undefined) guardEnd=start;
      }
    }
    start+=line.length;
  }
  return depth===0 ? guardEnd ?? source.length : undefined;
}

function make_insertion(source,form,cpp,names,eol) {
  const code=declaration(form,cpp);
  if (!code) return {status:'invalid'};
  const macros=new Set(Array.from(mask(source).matchAll(/^\s*#\s*define\s+([A-Za-z_]\w*)/gm),m=>m[1]));
  if (code.names.some(name=>names.has(name) || macros.has(name))) return {status:'conflict'};
  const offset=insertion_offset(source);
  if (offset===undefined) return {status:'invalid'};
  const prefix=source.slice(0,offset);
  const separator=!prefix ? '' : /(?:\r?\n){2}$/.test(prefix) ? '' : prefix.endsWith('\n') ? eol : eol+eol;
  return {status:'ok',offset,text:separator+code.text.replaceAll('\n',eol)+eol+(offset<source.length ? eol : ''),
    line:prefix.split('\n').length+(separator.match(/\n/g) || []).length};
}

module.exports={make_insertion};
