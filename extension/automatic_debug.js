'use strict';

const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs/promises');
const {findProgram, usableProgram} = require('./hostExecutables');
const {hasCurrentBuild} = require('./target');
const {hc32_debug_connection} = require('./hc32_debug_connection');
const {qemu_debug_target} = require('./qemu_debug_target');

const cortex_debug = 'marus25.cortex-debug';

function debug_text(vscode, en, zh) {
  return /^zh\b/i.test(vscode.env?.language || '') ? zh : en;
}

async function recorded_program(file) {
  if (typeof file === 'string' && path.isAbsolute(file) && await usableProgram(file,path.basename(file))) return file;
}

function debug_toolchain(cache) {
  const selected=cache.get('ZEPHYR_TOOLCHAIN_VARIANT');
  // FindHostTools may split zephyr/llvm into two cache entries.
  if (selected==='zephyr/gnu' || selected==='zephyr/llvm')
    return {variant:'zephyr',llvm:selected==='zephyr/llvm'};
  return {variant:selected,llvm:selected==='zephyr' && cache.get('TOOLCHAIN_VARIANT_COMPILER')==='llvm'};
}

async function image_sdk(cache,{variant,llvm}) {
  const config=cache.get('Zephyr-sdk_DIR');
  if (config && path.isAbsolute(config) && path.basename(config)==='cmake') return path.dirname(config);
  const home=cache.get('ZEPHYR_SDK_INSTALL_DIR');
  const sdk=home && path.isAbsolute(home) ? home : undefined;
  const selected=root=>!sdk || !path.relative(sdk,root) || !path.relative(sdk,path.dirname(root));
  if (llvm) {
    // clang is also a common host compiler. Only accept a marked Zephyr
    // installation with the SDK's llvm/bin layout, never a bare host LLVM.
    const compiler=cache.get('CMAKE_C_COMPILER');
    if (compiler && path.isAbsolute(compiler) && /^clang(?:-\d+)?(?:\.exe)?$/i.test(path.basename(compiler))) {
      const bin=path.dirname(compiler),family=path.dirname(bin),root=path.dirname(family);
      if (path.basename(bin)==='bin' && path.basename(family)==='llvm' && selected(root) &&
          await fs.stat(path.join(root,'sdk_version')).then(stat=>stat.isFile(),()=>false)) return root;
      return sdk;
    }
  }
  // The install hint can be a container of SDKs. IAR uses the Zephyr ARM
  // objcopy even when the compiler itself lives outside the SDK. Infer only
  // from the image's target tools, never from a directory scan or host gcc.
  if (['iar','zephyr'].includes(variant)) {
    for (const [key,name] of [['CMAKE_OBJCOPY','objcopy'],['CMAKE_C_COMPILER','gcc']]) {
      const file=cache.get(key);
      if (!file || !path.isAbsolute(file) ||
          path.basename(file).replace(/\.exe$/i,'')!=='arm-zephyr-eabi-'+name) continue;
      const bin=path.dirname(file),target=path.dirname(bin);
      if (path.basename(bin)!=='bin' || path.basename(target)!=='arm-zephyr-eabi') continue;
      const parent=path.dirname(target);
      const root=path.basename(parent)==='gnu' ? path.dirname(parent) : parent;
      if (selected(root)) return root;
    }
  }
  return sdk;
}

function qemu_directories(sdk,platform=process.platform,machine=os.machine()) {
  if (!sdk) return [];
  if (platform==='win32') return [path.join(sdk,'hosttools','qemu')];
  if (platform==='darwin') return [path.join(sdk,'hosttools','usr','bin')];
  // Linux SDK 1.x nests the host Poky sysroot under hosttools.
  const bin=path.join('sysroots',machine+'-pokysdk-linux','usr','bin');
  return [path.join(sdk,'hosttools',bin),path.join(sdk,bin)];
}

async function arm_emulator(target,env,tr,sdk) {
  const recorded=await recorded_program(target.cache.get('QEMU'));
  if (recorded) return recorded;
  if (target.commandDefinitions?.includes('QEMU')) throw Error(tr(
    'QEMU is unavailable. Set -DQEMU to an executable qemu-system-arm path and reconfigure.',
    '指定的 QEMU 不可用。请将 -DQEMU 设为 qemu-system-arm 可执行文件的路径，然后重新配置。'));
  // Match Zephyr's exclusive QEMU_BIN_PATH search on a cache miss.
  const alternate=env.QEMU_BIN_PATH;
  const directories=alternate ? alternate.split(';') : qemu_directories(sdk);
  const emulator=await findProgram('qemu-system-arm',{directories,env,includeHostPath:!alternate});
  if (emulator) return emulator;
  if (alternate) throw Error(tr(
    'Check QEMU_BIN_PATH for qemu-system-arm and reconfigure.',
    '请检查 QEMU_BIN_PATH 目录中是否有 qemu-system-arm，然后重新配置。'));
  throw Error(tr('Install qemu-system-arm or the Zephyr SDK QEMU host tools and reconfigure.','请安装 qemu-system-arm 或 Zephyr SDK 的 QEMU 主机工具，然后重新配置。'));
}

// An external compiler can share the SDK's host tools without using its
// target tools. Only search the selected prefix, never a second SDK or PATH.
function arm_gdb_search(cache,variant,root) {
  if (['zephyr','iar','armclang'].includes(variant)) {
    if (!root) return;
    const bin=path.join('arm-zephyr-eabi','bin');
    return {name:'arm-zephyr-eabi-gdb',directories:[path.join(root,'gnu',bin),path.join(root,bin)]};
  }
  if (variant!=='gnuarmemb' && variant!=='cross-compile') return;
  const arm=variant==='gnuarmemb';
  const home=cache.get('GNUARMEMB_TOOLCHAIN_PATH');
  const prefix=arm ? 'arm-none-eabi-' : cache.get('CROSS_COMPILE');
  if (typeof prefix!=='string' || !prefix.endsWith('-')) return;
  const name=path.basename(prefix)+'gdb';
  if (arm && home && path.isAbsolute(home)) return {name,directories:[path.join(home,'bin')]};
  if (path.isAbsolute(prefix)) return {name,directories:[path.dirname(prefix)]};
  // CMake can cache a bare CROSS_COMPILE alongside the resolved compiler.
  const compiler=cache.get('CMAKE_C_COMPILER');
  if (compiler && path.isAbsolute(compiler) &&
      path.basename(compiler).match(/^(.+-)gcc(?:-\d+(?:\.\d+)*)?(?:\.exe)?$/i)?.[1]===prefix)
    return {name,directories:[path.dirname(compiler)]};
}

async function arm_debugger(target,tr,variant,sdk) {
  const {cache,commandDefinitions}=target;
  // An explicit CMake definition applies to this image, even if runners.yaml
  // still names an earlier debugger or a non-Python sibling is installed.
  if (commandDefinitions?.includes('CMAKE_GDB')) {
    const chosen=await recorded_program(cache.get('CMAKE_GDB'));
    if (!chosen) throw Error(tr(
      'CMAKE_GDB is unavailable. Specify an absolute path to an executable ARM GDB and reconfigure.',
      '指定的 CMAKE_GDB 不可用。请填写 ARM GDB 可执行文件的绝对路径，然后重新配置。'));
    return chosen;
  }
  const vendor=variant==='iar' || variant==='armclang';
  const search=arm_gdb_search(cache,variant,sdk);
  let generic;
  // ArmClang's bintools can put mdb in CMAKE_GDB. It is not a GDB/MI
  // driver. IAR can miss plain SDK GDB when its Python build is absent.
  for (const recorded of new Set([target.runnerData?.config?.gdb,cache.get('CMAKE_GDB')])) {
    if (typeof recorded!=='string' || !path.isAbsolute(recorded)) continue;
    const name=path.basename(recorded);
    if (variant==='armclang' && /^mdb(?:\.exe)?$/i.test(name)) continue;
    if ((vendor || variant==='zephyr' || search) && /^gdb(?:\.exe)?$/i.test(name)) {
      generic??=recorded;
      continue;
    }
    // The SDK's Python GDB can require a separate host Python DLL on Windows.
    const plain=recorded.replace(/-gdb-py(?=\.exe$|$)/i,'-gdb');
    const driver=(plain!==recorded && await recorded_program(plain)) || await recorded_program(recorded);
    if (driver) return driver;
  }
  // LLVM may record a host-only gdb (e.g. MinGW). Prefer the image's
  // cross debugger if its own toolchain can supply one.
  if (search) {
    const driver=await findProgram(search.name,{directories:search.directories,includeHostPath:false});
    if (driver) return driver;
  }
  const fallback=await recorded_program(generic);
  if (vendor && !fallback) throw Error(tr(
    'This image needs an ARM GDB/MI debugger. Set -DCMAKE_GDB to its absolute path and reconfigure.',
    '当前镜像需要支持 GDB/MI 的 ARM 调试器。请将 -DCMAKE_GDB 设置为其绝对路径，然后重新配置。'));
  return fallback;
}

async function image_file(target) {
  const reported = target.runnerData?.config?.elf_file;
  const dir = path.join(target.buildDir.fsPath,'zephyr');
  const file = path.resolve(dir,typeof reported === 'string' && reported ? reported : 'zephyr.elf');
  const relative = path.relative(target.buildDir.fsPath,file);
  if (path.isAbsolute(relative) || relative === '..' || relative.startsWith('..'+path.sep)) return;
  const handle = await fs.open(file,'r').catch(()=>undefined);
  if (!handle) return;
  try {
    const header = Buffer.alloc(20);
    const {bytesRead} = await handle.read(header,0,20,0);
    if (bytesRead === 20 && header.subarray(0,6).equals(Buffer.from([0x7f,69,76,70,1,1])) &&
        header.readUInt16LE(18) === 40) return file;
  } finally { await handle.close(); }
}

/** Construct a transient debugger configuration from this image's generated build metadata. */
async function automatic_configuration(vscode, context, snapshot) {
  const {target,setup} = snapshot;
  const tr = (en,zh)=>debug_text(vscode,en,zh);
  const cache_dir = target.cache.get('CMAKE_CACHEFILE_DIR');
  if (!hasCurrentBuild(snapshot) || target.conflictingRunnerMetadata || target.invalidRunners ||
      (cache_dir && path.relative(cache_dir,target.buildDir.fsPath))) {
    throw Error(tr('Configure and build the selected application and board in Build first.','请在构建页为所选应用和开发板重新配置并构建。'));
  }
  const board = target.board;
  const hc32 = board === 'uyup_rpi_a/hc32f4a0pitb' && target.runner === 'pyocd';
  const executable = await image_file(target);
  if (!executable) throw Error(tr('Build this application for ARM first. Its selected image has no usable ARM ELF.','请先为 ARM 构建当前应用。所选构建目录中找不到可用的 ARM ELF。'));
  const qemu = !hc32 && await qemu_debug_target(target,executable);
  if (qemu?.unsupported) throw Error(tr('This generated QEMU target needs additional emulation options. Create a matching project launch configuration.',
    '当前 QEMU 调试目标需要额外的模拟设备或启动参数。请为此工程添加匹配的启动配置。'));
  if (!qemu && !hc32) throw Error(tr(
    `No automatic debugger for ${board} (runner ${target.runner || '—'}). Add a matching launch configuration to this workspace.`,
    `开发板 ${board}（runner ${target.runner || '—'}）尚无自动调试配置。请在当前工作区添加匹配的启动配置。`));
  if (hc32 && !vscode.extensions.getExtension(cortex_debug)) throw Error(tr(
    'Install and enable Cortex-Debug (marus25.cortex-debug) in this workspace, then start debugging again.',
    '请在当前工作区安装并启用 Cortex-Debug（marus25.cortex-debug），然后重新启动调试。'));
  const toolchain=debug_toolchain(target.cache);
  const sdk=await image_sdk(target.cache,toolchain);
  const gdbPath = await arm_debugger(target,tr,toolchain.variant,sdk);
  if (!gdbPath) throw Error(tr('Repair the ARM GDB recorded in runners.yaml and reconfigure the build.','请检查 runners.yaml 记录的 ARM GDB 路径，然后重新配置构建。'));
  const config = {type:'cortex-debug',name:`Zephyr · ${board} · ${path.basename(setup.app)}`,cwd:setup.app,
    executable,gdbPath,toolchainPath:path.dirname(gdbPath),toolchainPrefix:path.basename(gdbPath).replace(/-gdb(?:-py)?(?:\.exe)?$/i,'')};
  if (hc32) {
    const connection = await hc32_debug_connection(vscode,context,snapshot,executable,tr);
    return connection && {...config,...connection};
  }
  const serverpath=await arm_emulator(target,snapshot.environment || process.env,tr,sdk);
  return {type:'zephyr-gdb',request:'launch',name:config.name,cwd:config.cwd,executable,gdbPath,
    serverpath,...qemu,runToEntryPoint:'main'};
}

module.exports = {automatic_configuration, debug_text, image_file, qemu_directories};
