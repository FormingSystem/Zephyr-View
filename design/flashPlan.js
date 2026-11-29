'use strict';

/** Resolve only board-declared runners. Both the command preview and extension host use this plan. */
const ZephyrFlashPlan = (() => {
  const hc32_board='uyup_rpi_a/hc32f4a0pitb';
  function domainImages(model, domain) {
    if (!domain) return model.order.map(name => model.images.find(image => image.name === name)).filter(Boolean);
    return model.images.filter(image => image.name === domain);
  }

  function runnerChoices(images) {
    const first = images[0]?.runners || [];
    return first.filter(name => images.every(image => image.runners.includes(name)));
  }

  function cmsis_id(value) {
    if (typeof value !== 'string') return;
    const serial=value.replace(/^cmsisdap:/i,'');
    if (serial && !/^-|[:\s*?\x00-\x1f\x7f]/u.test(serial) && serial.length<=500) return 'cmsisdap:'+serial;
  }

  function forwards_probe_selection(args) {
    return args.some((arg,i)=>{
      const forwarded=/^--(?:tool|flash)-opt=(.*)$/.exec(arg)?.[1] ??
        /^-O=?(.*)$/.exec(arg)?.[1] ??
        (/^(?:--(?:tool|flash)-opt|-O)$/.test(args[i-1])?arg:'');
      return /(?:^|\s)(?:-u\S*|--(?:uid|probe|board)(?:=|\s|$))/.test(forwarded);
    });
  }

  function plan(model, selection) {
    const {domain = '', runner = ''} = selection;
    let device=selection.device ?? '';
    const images = domainImages(model, domain);
    const names = images.map(image => runner || image.defaultRunner);
    const result = {images, names, runners:runnerChoices(images)};
    if (!images.length || (runner && !result.runners.includes(runner))) return {...result,issue:'runner'};
    if (images.some((image,i) => !image.runners.includes(names[i]))) return {...result,issue:'runner'};
    if (names.some(name=>model.tools?.[name]===null)) return {...result,issue:'probeTool'};
    if (!model.west) return {...result,issue:'west'};
    if (model.system && model.domainFlag===false && !domain) return {...result,issue:'domain'};
    const capabilities = names.map(name => model.caps[name]);
    result.device = capabilities.every(caps => caps?.device);
    const hc32=images.map((image,i)=>image.board===hc32_board && names[i]==='pyocd');
    result.cmsis=hc32.some(Boolean);
    if (result.cmsis) {
      if (!hc32.every(Boolean)) return {...result,issue:'mixed'};
      result.device=Boolean(result.device || model.caps.pyocd?.deviceOption);
      if (!result.device) return {...result,issue:'cmsisRunner'};
      if (model.hc32ProbeError) return {...result,issue:'cmsisSetting'};
      const declared=images.flatMap(image=>image.deviceIds.pyocd || []);
      const pins=[...declared,...(model.hc32Probe?[model.hc32Probe]:[])].map(cmsis_id);
      if (pins.includes(undefined) || new Set(pins).size>1) return {...result,issue:'pinned'};
      // These options are appended by the runner after -u and could replace the selected backend.
      if (images.some(image=>forwards_probe_selection(image.args?.pyocd || []))) return {...result,issue:'pinned'};
      device=cmsis_id(device || pins[0]);
      if (!device) return {...result,issue:'cmsisProbe'};
      if (pins.length && device!==pins[0]) return {...result,issue:'pinned'};
      result.probe=device;
    }
    if (device && !result.device) return {...result,issue:'mixed'};
    if (typeof device !== 'string' || device.length>512 || /^-|[\x00-\x1f\x7f*?]/u.test(device)) return {...result,issue:'device'};
    if (!result.cmsis && device && images.some((img,i) => (img.deviceIds[names[i]] || []).some(id => id !== device)))
      return {...result,issue:'pinned'};
    if (images.some(image => !image.files.length)) return {...result,issue:'image'};
    const oneRunner=names.every(name=>name===names[0]) && names[0];
    if (!oneRunner && names.some(name=>model.selectedTools?.includes(name) && model.caps[name]?.toolOption))
      return {...result,issue:'perImageTool'};
    const args = ['flash','-d',model.system && model.domainFlag===false ? images[0].dir : model.root];
    if (model.noRebuild) args.push(model.noRebuild);
    if (domain && model.system && model.domainFlag!==false) args.push('--domain',domain);
    if (runner) args.push('-r',runner);
    const toolOption=oneRunner && model.caps[oneRunner]?.toolOption;
    if (toolOption && model.tools?.[oneRunner]) {
      const fromBoard=images.some(image=>image.args?.[oneRunner]?.some(arg=>arg===toolOption || arg.startsWith(toolOption+'=')));
      if (!fromBoard || model.selectedTools?.includes(oneRunner)) args.push(toolOption,model.tools[oneRunner]);
    }
    if (result.cmsis) args.push(model.caps.pyocd.deviceOption || '--dev-id',device);
    else if (device && !images.every((img,i) => img.deviceIds[names[i]]?.includes(device))) {
      if (images.some((img,i) => img.deviceIds[names[i]]?.includes(device))) return {...result,issue:'mixed'};
      args.push('--dev-id',device);
    }
    return {...result,args};
  }

  function command(executable, args) {
    return [executable,...args].map(arg => /[\s"]/u.test(arg) ? '"'+arg.replace(/"/g,'\\"')+'"' : arg).join(' ');
  }
  return {plan,command,hc32_board};
})();
if (typeof module !== 'undefined') module.exports = ZephyrFlashPlan;
