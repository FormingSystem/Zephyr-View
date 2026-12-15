'use strict';

const {execFile}=require('node:child_process');
const {randomUUID}=require('node:crypto');
const {existsSync,readFileSync,statSync}=require('node:fs');
const path=require('node:path');
const {command_args}=require('./sourceHeaderDiscovery');
const {tokenize_controls}=require('./threadSource');

// Zephyr SDK's Clang config selects the link runtime. Never forward a driver
// config or assume a file with this name still contains only the link option.
function link_only_config(compiler,file) {
  if (!file || !path.isAbsolute(file)) return false;
  const known=path.resolve(path.dirname(compiler),'../../cmake/zephyr/llvm/clang_compiler_rt.cfg');
  if (path.relative(known,file)!=='') return false;
  try {
    const stat=statSync(file);
    if (!stat.isFile() || stat.size>4096) return false;
    const options=readFileSync(file,'utf8').split(/\r?\n/).map(line=>line.trim())
      .filter(line=>line && !line.startsWith('#'));
    return options.length===1 && options[0]==='--rtlib=compiler-rt';
  } catch {return false;}
}

// Share the build's language and preprocessing flags without replaying its outputs.
function preprocessing_command(entry) {
  if (!entry || !path.isAbsolute(entry.directory || '') || !entry.file) return;
  const args=entry.arguments || command_args(entry.command,process.platform==='win32');
  if (!Array.isArray(args) || !args.every(arg=>typeof arg==='string')) return;
  const [compiler,...flags]=args,source=path.resolve(entry.directory,entry.file);
  if (!compiler || !path.isAbsolute(compiler)) return;
  const driver=/^(?:[\w.+-]+-)?(gcc|g\+\+|clang|clang\+\+)(?:-\d+(?:\.\d+)*)?(?:\.exe)?$/i.exec(path.basename(compiler));
  if (!driver) return;
  const cwd=path.dirname(source),keep=[];
  // GCC searches cwd first for a quoted include from stdin. Run in the
  // actual source directory and rebase command-line paths from the build cwd.
  // In particular a generated header in build/ must not shadow src/board.h.
  const rootPath=value=>path.resolve(entry.directory,value);
  const takesPath=/^(-isystem|-idirafter|-iquote|-imacros|-include|-isysroot|-I)(.*)$/;
  const clang=/^clang/i.test(driver[1]),cxx=driver[1].endsWith('++');
  const ext=path.extname(source);
  let input=false,language=ext==='.c' && !cxx?'c':/^(?:\.c|\.C|\.cc|\.cxx|\.cpp|\.c\+\+|\.cp)$/.test(ext)?'c++':undefined;
  for (let i=0;i<flags.length;i++) {
    const arg=flags[i];
    if (path.resolve(entry.directory,arg)===source) {input=true;continue;}
    if (['-c','-MD','-MMD','-MP'].includes(arg)) continue;
    if (clang && /^-f(?:no-)?color-diagnostics$/.test(arg)) continue;
    if (clang && (arg==='--config' || arg.startsWith('--config='))) {
      if (!link_only_config(compiler,arg==='--config'?flags[++i]:arg.slice(9))) return;
      continue;
    }
    if (['-o','-MF','-MT','-MQ'].includes(arg)) {if (!flags[++i]) return;continue;}
    if (arg==='-x') {language=flags[++i];if (input || !['c','c++'].includes(language)) return;continue;}
    const location=takesPath.exec(arg);
    if (location || arg==='--sysroot' || arg.startsWith('--sysroot=')) {
      const option=location?.[1] || '--sysroot';
      const value=location?.[2] || (arg.startsWith('--sysroot=')?arg.slice(10):flags[++i]);
      if (!value || /^[-@$=]/.test(value)) return;
      const absolute=rootPath(value);
      // A missing -include argument can fall back to system include paths.
      // Conservatively avoid changing the original search on such commands.
      if (['-include','-imacros'].includes(option) && !existsSync(absolute)) return;
      keep.push(option,absolute);continue;
    }
    if (['-D','-U','-target'].includes(arg)) {
      const next=flags[++i];if (!next || next.startsWith('-') || next.startsWith('@')) return;
      keep.push(arg,next);continue;
    }
    if (/^-specs=(?:picolibc|nano|nosys)\.specs$/.test(arg)) {
      const name=arg.slice(7);
      if (existsSync(path.join(entry.directory,name)) || existsSync(path.join(cwd,name))) return;
      keep.push(arg);continue;
    }
    if (arg==='-Wold-style-definition' || arg==='-fcheck-new' || /^-[DU].+/.test(arg) ||
        /^-f(?:no-lto|(?:no-)?omit-frame-pointer|no-builtin-[A-Za-z_]\w*)$/.test(arg) ||
        /^-(?:-target|std|march|mabi|mcpu|mtune|mcmodel|mfpu|mfloat-abi|mtls-dialect)=[\w./:\\=+,-]+$/.test(arg) ||
        /^-m(?:thumb|arm|little-endian|big-endian|32|64|no-[\w-]+|strict-align|general-regs-only)$/.test(arg) ||
        /^-m(?:fp16-format=(?:ieee|alternative|none)|tp=(?:soft|auto|cp15|tpidrurw|tpidruro|tpidrprw))$/.test(arg) ||
        /^-f(?:no-)?(?:pic|pie|PIC|PIE|exceptions|rtti|short-enums|short-wchar|signed-char|unsigned-char|freestanding|hosted|openmp|pthread|fast-math|common|builtin|strict-aliasing|printf-return-value|asynchronous-unwind-tables|reorder-functions|defer-pop|function-sections|data-sections)$/.test(arg) ||
        /^-f(?:macro-prefix-map|file-prefix-map|tls-model)=/.test(arg) ||
        /^-(?:O[0-3sgz]|Ofast|Og|g[\w-]*|nostdinc\+*|nostdlibinc|undef|pthread|ansi|pedantic(?:-errors)?|W(?:all|extra|error|no-|format|pointer|double|expansion|shadow|unused|implicit|undef|strict|cast|missing|sign|conversion)[\w=+-]*|fdiagnostics-color=[\w-]+|-param=[\w=-]+)$/.test(arg)) {
      keep.push(arg);continue;
    }
    return;
  }
  if (input && language) return {compiler,source,cwd,args:[...keep,'-E','-x',language,'-']};
}

function probe_source(text,source,tag) {
  const {directives}=tokenize_controls(text);
  if (!directives.length || /^\s*#\s*(?:line\b|elifn?def\b|\d)/m.test(text) || /\b__(?:BASE_FILE|TIMESTAMP)__\b/.test(text)) return;
  const filename=JSON.stringify(source.replaceAll('\\','/')),lines=text.split(/\r\n|\r|\n/);
  const lineMap=new Map(),insertions=new Map(),nesting=[];
  for (const d of directives) {
    // A trailing block comment can carry over onto the proposed probe line.
    if (d.raw.lastIndexOf('/*')>d.raw.lastIndexOf('*/')) return;
    const last=d.line+(text.slice(d.start,d.end).match(/\\(?:\r\n|[\n\r])/g) || []).length;
    if (['if','ifdef','ifndef'].includes(d.key)) nesting.push(0);
    if (!nesting.length) return;
    // In a skipped arm the preprocessor ignores #line too. Evaluate each elif
    // as an equivalent nested if inside else, where #line takes effect before
    // the expression (including a __LINE__ macro inherited from a header).
    if (d.key==='elif') {
      lines[d.line-1]=lines[d.line-1].slice(0,d.column)+'#else\n#line '+d.line+' '+filename+'\n'+
        lines[d.line-1].slice(d.column).replace(/^#\s*elif\b/,'#if');
      nesting[nesting.length-1]++;
    }
    if (d.key==='endif') lines[d.line-1]='#endif\n'.repeat(nesting.pop())+lines[d.line-1];
    const marker=d.key==='endif'?'':'#pragma '+tag+' '+d.line+'\n';
    if (marker) lineMap.set(d.line,false);
    insertions.set(last,marker+'#line '+(last+1)+' '+filename);
  }
  const input=['#line 1 '+filename];
  for (let i=0;i<lines.length;i++) {
    input.push(lines[i]);
    if (insertions.has(i+1)) input.push(insertions.get(i+1));
  }
  input.push('#pragma '+tag+' end','');
  return {input:input.join('\n'),lineMap};
}

/** Observe which original conditional arms survive in the matched CMake compiler. */
async function compiler_branches(entry,text) {
  const command=preprocessing_command(entry);
  if (!command) return;
  const tag='zv_branch_'+randomUUID().replaceAll('-','');
  const probe=probe_source(text,command.source,tag);
  if (!probe) return;
  const env=compiler_environment(entry.directory);
  return new Promise(resolve=>{
    const child=execFile(command.compiler,command.args,{cwd:command.cwd,env,windowsHide:true,timeout:8000,maxBuffer:32*1024*1024},
      (error,output)=>{
        if (error || !output.includes('#pragma '+tag+' end')) return resolve();
        for (const match of output.matchAll(new RegExp('^#pragma '+tag+' (\\d+)\\s*$','gm'))) {
          const line=Number(match[1]);if (probe.lineMap.has(line)) probe.lineMap.set(line,true);
        }
        resolve(probe.lineMap);
      });
    child.stdin?.on('error',()=>{});
    child.stdin?.end(probe.input);
  });
}

function compiler_environment(directory) {
  const env={...process.env};
  for (const name of ['CPATH','C_INCLUDE_PATH','CPLUS_INCLUDE_PATH']) {
    if (env[name]) env[name]=env[name].split(path.delimiter).map(dir=>path.resolve(directory,dir)).join(path.delimiter);
  }
  delete env.DEPENDENCIES_OUTPUT;delete env.SUNPRO_DEPENDENCIES;
  return env;
}
module.exports={compiler_branches,preprocessing_command,compiler_environment};
