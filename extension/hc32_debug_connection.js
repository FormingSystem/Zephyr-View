'use strict';

const path = require('node:path');
const {execFile} = require('node:child_process');
const {promisify} = require('node:util');
const {findProgram} = require('./hostExecutables');
const {listProbeTools} = require('./probeInventory');
const {deviceIds} = require('./flashMetadata');
const execute = promisify(execFile);

async function run_json(file,args,timeout) {
  const {stdout} = await execute(file,args,{windowsHide:true,timeout,maxBuffer:512*1024});
  return JSON.parse(stdout);
}

function runner_settings(target) {
  const args = target.runnerData?.args?.pyocd || [];
  const value = prefix=>args.find(arg=>typeof arg === 'string' && arg.startsWith(prefix))?.slice(prefix.length);
  const pins=[...new Set(deviceIds(args,'pyocd'))];
  return {target:value('--target='),frequency:value('--frequency='),uid:pins[0],
    invalidPin:pins.length>1 || pins.some(id=>typeof id!=='string' || !id.trim()),
    project:value('--tool-opt=--project='),config:value('--tool-opt=--config=')};
}

async function choose_probe(vscode, probes, uid, tr) {
  const unique = probes.filter(probe=>probe.unique_id && (!uid || probe.unique_id === uid));
  if (!unique.length) throw Error(tr(`Connect the CMSIS-DAP probe ${uid || ''} and check the workspace debug probe setting.`,
    `请连接 CMSIS-DAP 探针 ${uid || ''} 并核对工作区的调试探针设置。`));
  if (unique.length === 1) return unique[0].unique_id;
  const choice = await vscode.window.showQuickPick(unique.map(probe=>({label:probe.info || probe.product_name,
    description:probe.unique_id})),{placeHolder:tr('Choose the SWD probe connected to this board','选择连接当前开发板的 SWD 探针')});
  return choice?.description;
}

/** Read the current application's probe binding without enumerating or opening a debug probe. */
function project_probe_binding(vscode,context,snapshot,runner_uid,tr) {
  const configuration = vscode.workspace.getConfiguration('zephyrWorkbench',snapshot.folder.uri);
  const explicit = configuration.get('debugProbe','').trim(), serial_port = configuration.get('debugSerialPort','').trim();
  if (explicit && !/^cmsisdap:[^:\s]+$/i.test(explicit)) throw Error(tr('Set debugProbe to cmsisdap: followed by the full USB serial number.',
    '请将 debugProbe 设置为 cmsisdap: 和完整的 USB 序列号。'));
  if (runner_uid?.includes(':') && !/^cmsisdap:/i.test(runner_uid)) throw Error(tr(
    'The board runner selects another probe backend. Check the HC32 board runner configuration.',
    '开发板 runner 选择了其他探针后端，请核对 HC32 开发板的 runner 配置。'));
  const key = 'debug.probe:'+JSON.stringify([snapshot.folder.uri.toString(),snapshot.setup.app,snapshot.target.board]);
  const pin = explicit.replace(/^cmsisdap:/i,''), runner_pin = runner_uid?.replace(/^cmsisdap:/i,'');
  if (pin && runner_pin && pin !== runner_pin) throw Error(tr('The workspace and board runner select different probe serial numbers.',
    '工作区与开发板 runner 选择的探针序列号不同。'));
  const expected = pin || runner_pin || (!serial_port && context.workspaceState.get(key)) || '';
  return {expected,serial_port,key,remember:!pin && !runner_pin && !serial_port};
}

/** Keep the USB backend restricted even during discovery and bind a composite UART by USB serial. */
async function project_probe(vscode,context,snapshot,python,runner_uid,tr) {
  const {expected,serial_port,key,remember} = project_probe_binding(vscode,context,snapshot,runner_uid,tr);
  const found = await run_json(python,['-B',path.join(__dirname,'hc32_debug_image.py'),'--probes',serial_port,expected],10000);
  if (found.error) throw Error(tr(`Check CMSIS-DAP probe and serial port settings. ${found.error}`,
    `请核对 CMSIS-DAP 探针与串口设置。${found.error}`));
  const uid = await choose_probe(vscode,found.boards || [],found.serial_uid || expected,tr);
  if (uid && remember) await context.workspaceState.update(key,uid);
  return uid && 'cmsisdap:'+uid;
}

/** Verify the ELF over the chosen SWD connection before attaching without programming the board. */
async function hc32_debug_connection(vscode, context, snapshot, executable, tr) {
  const {target} = snapshot;
  const settings = runner_settings(target);
  if (settings.invalidPin) throw Error(tr('The board runner has conflicting or incomplete probe IDs.',
    '开发板 runner 声明了冲突或不完整的探针序列号，请核对构建配置。'));
  if (settings.target !== 'hc32f4a0xi' || !/^\d+$/.test(settings.frequency || '') ||
      !path.isAbsolute(settings.project || '') || !path.isAbsolute(settings.config || '')) {
    throw Error(tr('Reconfigure the HC32 board to generate its pyOCD target, frequency, project and configuration paths.',
      '请重新配置 HC32 开发板，生成包含目标、频率、项目目录与配置路径的 pyOCD runner 参数。'));
  }
  const cached_python = target.cache.get('Python3_EXECUTABLE');
  const inventory = await listProbeTools(context,snapshot.folder,{...snapshot,tools:{python:cached_python}},false,'pyocd');
  const serverpath = inventory.find(tool=>tool.id === 'pyocd')?.path;
  if (!serverpath) throw Error(tr('Select the installed pyOCD executable in Probe support.','请在探针支持页选择已安装的 pyOCD 可执行文件。'));
  const dir = path.dirname(serverpath);
  const python = await findProgram(process.platform==='win32'?'python':'python3',{directories:[dir],includeHostPath:false});
  if (!python) throw Error(tr('Select pyOCD from a Python environment with pyelftools installed.','请选择已安装 pyelftools 的 Python 环境中的 pyOCD。'));
  const uid = await project_probe(vscode,context,snapshot,python,settings.uid,tr);
  if (!uid) return;
  const checked = await run_json(python,['-B',path.join(__dirname,'hc32_debug_image.py'),executable,uid,
    settings.target,settings.frequency,settings.project,settings.config],30000);
  if (!checked.matched) throw Error(tr(`HC32 attach stopped: ${checked.reason}. Select the matching ELF or flash this application from the Flash page first.`,
    `HC32 已停止附加：${checked.reason}。请选择与板上固件匹配的 ELF，或先在烧录页烧录当前应用。`));
  // Cortex-Debug 1.12 maps boardId to the obsolete --board option. pyOCD accepts --uid.
  return {request:'attach',servertype:'pyocd',serverpath,targetId:settings.target,
    serverArgs:['--uid',uid,'--frequency',settings.frequency,'--project',settings.project,'--config',settings.config,
      '--connect','attach','--no-wait','-O','auto_unlock=false']};
}

module.exports = {hc32_debug_connection,project_probe,project_probe_binding,runner_settings};
