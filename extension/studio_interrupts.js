'use strict';

const {compatible_branches}=require('./sourcePreprocessor');
const {resolve_uri}=require('./sourceHeaderDiscovery');

function irq_number(text) {
  const literal=String(text || '').trim().replace(/^\(\s*([^()]*)\s*\)$/,'$1').trim();
  const match=/^(0x[\da-f]+|0b[01]+|0[0-7]*|[1-9]\d*)[ul]*$/i.exec(literal);
  if (!match) return;
  const n=/^0\d/.test(match[1])?parseInt(match[1],8):Number(match[1]);
  if (Number.isSafeInteger(n)) return n;
}

/** Use the selected build image's generated devicetree and final Kconfig. */
async function interrupt_config(api,build,macro_names) {
  if (!build) return {};
  const read=async name=>Buffer.from(await api.workspace.fs.readFile(resolve_uri(build,name))).toString('utf8');
  const [header,config]=await Promise.all([
    read('zephyr/include/generated/zephyr/devicetree_generated.h').catch(()=>read('zephyr/include/generated/devicetree_generated.h')).catch(()=>''),
    read('zephyr/.config').catch(()=>'')
  ]);
  const defines=new Map(),devices=[];
  if (macro_names) {
    for (const match of header.matchAll(/^\s*#\s*define\s+([A-Za-z_]\w*)/gm)) macro_names.add(match[1]);
    for (const match of config.matchAll(/^(CONFIG_\w+)=/gm)) macro_names.add(match[1]);
    const auto=await read('zephyr/include/generated/zephyr/autoconf.h').catch(()=>read('zephyr/include/generated/autoconf.h')).catch(()=>'');
    for (const match of auto.matchAll(/^\s*#\s*define\s+([A-Za-z_]\w*)/gm)) macro_names.add(match[1]);
  }
  for (const row of header.split('\n')) {
    const match=/^#define\s+(DT_N\w*)\s+(\w+)\s*$/.exec(row);
    if (match && /_IRQ(?:_LEVEL|_IDX_\d+_(?:VAL_irq|CONTROLLER))$|_STATUS_okay$|^DT_N_(?:NODELABEL|ALIAS)_/.test(match[1])) defines.set(match[1],match[2]);
  }
  for (const [key,value] of defines) {
    const parts=/^(.*)_IRQ_IDX_(\d+)_VAL_irq$/.exec(key);
    if (!parts || defines.get(parts[1]+'_STATUS_okay')!=='1') continue;
    const [,node,index]=parts;
    devices.push({node,index:Number(index),line:irq_number(value),level:Number(defines.get(node+'_IRQ_LEVEL')),
      controller:defines.get(node+'_IRQ_IDX_'+index+'_CONTROLLER')});
  }
  const labels=new Map(),claims=new Map();
  for (const [key,value] of defines) if (key.startsWith('DT_N_NODELABEL_') && value.startsWith('DT_N')) {
    labels.set(value,labels.get(value) || key.slice('DT_N_NODELABEL_'.length));
  }
  for (const dev of devices) {
    dev.label=labels.get(dev.node) || dev.node;
    dev.domain=labels.get(dev.controller) || dev.controller;
    if (!dev.controller || dev.line===undefined) continue;
    const key=dev.controller+'/'+dev.line;
    if (!claims.has(key)) claims.set(key,new Set());
    claims.get(key).add(dev.label);
  }
  for (const dev of devices) dev.peers=[...(claims.get(dev.controller+'/'+dev.line) || [])].filter(label=>label!==dev.label);
  return {defines,devices,shared:/^CONFIG_SHARED_INTERRUPTS=y\r?$/m.test(config)};
}

function resolve_interrupt(binding,config) {
  const text=(binding.irqAlias || binding.number).trim();
  const value=irq_number(text);
  if (value!==undefined) return value;
  const dt=/^DT_(IRQN|IRQN_BY_IDX|IRQ_BY_IDX|IRQ)\s*\(\s*DT_(NODELABEL|ALIAS)\s*\(\s*(\w+)\s*\)\s*(?:,\s*(\d+|irq))?\s*(?:,\s*(irq))?\s*\)$/.exec(text);
  if (!dt) return;
  const [,api,label,name,index,cell]=dt;
  if ((api==='IRQN' && index) || (api==='IRQ' && index!=='irq') ||
      (api==='IRQ_BY_IDX' && (!cell || !/^\d+$/.test(index))) || (api==='IRQN_BY_IDX' && (!/^\d+$/.test(index) || cell))) return;
  const node=config.defines?.get('DT_N_'+label+'_'+name);
  const device=config.devices?.find(d=>d.node===node && d.index===Number(index==='irq'?0:index || 0));
  if (device && (device.level===1 || !api.startsWith('IRQN'))) return device.line;
}

/** Repeated claims are review candidates. Shared IRQs and dynamic registrations can be intentional. */
function bind_interrupts(bindings,config={}) {
  const groups=new Map();
  for (const binding of bindings) {
    binding.vector=resolve_interrupt(binding,config);
    binding.peers=[];
    if (binding.vector===undefined) continue;
    const group=groups.get(binding.vector) || [];
    for (const other of group) {
      if (binding.uri===other.uri && !compatible_branches(binding.branch,other.branch)) continue;
      other.peers.push(binding.id);binding.peers.push(other.id);
    }
    group.push(binding);groups.set(binding.vector,group);
  }
  return {bindings,devices:config.devices || [],shared:config.shared===true};
}
module.exports={interrupt_config,bind_interrupts};
