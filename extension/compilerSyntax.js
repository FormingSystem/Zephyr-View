'use strict';

const path=require('node:path');
const {execFile}=require('node:child_process');
const {compiler_environment,preprocessing_command}=require('./compilerBranchEvidence');

/** Check a single translation unit using the language, headers and target of its build. */
async function check_translation_unit(entry,text,dirty=false) {
  const command=preprocessing_command(entry);
  if (!command) return {status:'options'};
  const language=command.args.at(-2),compiler=path.basename(command.compiler);
  const base={compiler,language,standard:command.args.find(arg=>arg.startsWith('-std='))?.slice(5)};
  const env={...compiler_environment(entry.directory),LC_ALL:'C',LANG:'C'};
  const args=[...command.args.slice(0,-4),'-fsyntax-only','-Wreturn-type','-fdiagnostics-color=never','-x',language];
  if (dirty && /\b__(?:BASE_FILE|TIMESTAMP)__\b/.test(text)) return {...base,status:'unsaved'};
  // A saved file keeps its real name even for compiler built-ins. For a dirty
  // editor, feed the live text and map diagnostics and __FILE__ to its source.
  args.push(dirty?'-':command.source);
  return new Promise(resolve=>{
    const child=execFile(command.compiler,args,{cwd:command.cwd,env,windowsHide:true,timeout:12000,maxBuffer:4*1024*1024},
      (error,_out,stderr)=>{
        const diagnostics=[];
        for (const line of stderr.split(/\r?\n/)) {
          const match=/^(.+?):(\d+)(?::(\d+))?:\s*(fatal error|error|warning):\s*(.*)$/.exec(line);
          if (!match) continue;
          const [,file,row,col,level,message]=match;
          const local=path.relative(command.source,path.resolve(command.cwd,file))==='';
          diagnostics.push({file:local?path.basename(command.source):file,local,line:Number(row),column:Number(col)||1,
            level:level==='warning'?'warning':'error',message});
        }
        let status='checked';
        if (error) {
          const errors=diagnostics.filter(d=>d.level==='error');
          status=error.killed || typeof error.code!=='number' || !errors.length?'unavailable':
            errors.some(d=>/No such file or directory|file not found/i.test(d.message))?'missingHeaders':'errors';
        }
        const reason=status==='unavailable'?(stderr.trim().split(/\r?\n/).find(Boolean) || error.message).slice(0,400):undefined;
        resolve({...base,status,diagnostics,reason});
      });
    child.stdin?.on('error',()=>{});
    const filename=JSON.stringify(command.source.replaceAll('\\','/'));
    child.stdin?.end(dirty?'#line 1 '+filename+'\n'+text.replace(/^\uFEFF/,''):undefined);
  });
}

/** Keep the diagnostics for the chosen function separate from other errors in the translation unit. */
function checked_graph(graph,check,definition) {
  const all=check.diagnostics || [];
  const local=all.filter(d=>d.local && d.line>=definition.line && d.line<=definition.endLine);
  const otherErrors=all.filter(d=>d.level==='error' && !local.includes(d));
  // Show the reason even when it originates in an included header.
  const diagnostics=[...local,...otherErrors].slice(0,32);
  const syntax={...check,diagnostics,omitted:local.length+otherErrors.length-diagnostics.length};
  if (syntax.status==='errors' && local.some(d=>d.level==='error')) return {issue:'compiler',syntax};
  return {...(graph || {issue:'unsupported'}),syntax};
}

module.exports={check_translation_unit,checked_graph};
