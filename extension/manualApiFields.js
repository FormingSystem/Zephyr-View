'use strict';

const {createHash}=require('node:crypto');

// Whitespace and comment indentation vary by checkout. A changed prototype
// or contract must not inherit the detailed conditions of a different SDK.
function contractKey(signature,comment) {
  const normalized=(signature+'\n'+comment).replace(/\s+/g,' ').trim();
  return createHash('sha256').update(normalized).digest('base64url');
}

// Only translate whole, unambiguous source phrases. An errno by itself is
// not evidence of the reason it was returned.
const reasons=new Map([
  ['general input / output error','发生输入输出错误。'],
  ['general input/output error','发生输入输出错误。'],
  ['i/o error','发生输入输出错误。'],
  ['general input/output errors','发生输入输出错误。'],
  ['i/o error when accessing an external gpio chip','访问外部 GPIO 芯片时发生输入输出错误。'],
  ['if there is a memory read/write error','读写内存时发生错误。'],
  ['or other negative errno if communication failed','通信失败，也可能返回其他负错误码。'],
  ['arguments are invalid','参数无效。'],
  ['if arguments are invalid','参数无效。'],
  ['if parameters are invalid','参数无效。'],
  ['if invalid arguments are provided','参数无效。'],
  ['invalid parameters','参数无效。'],
  ['invalid argument','参数无效。'],
  ['invalid parameter','参数无效。'],
  ['if an invalid argument is provided','参数无效。'],
  ['on invalid supplied data','传入的数据无效。'],
  ['if @p pct exceeds 99%','pct 超过 99%。'],
  ['if @p threshold exceeds stack size','threshold 超过栈大小。'],
  ["if there isn't sufficient ram in the caller's resource pool",'调用者的资源池中没有足够的内存。'],
  ['if null pointers, otherwise 0','传入了空指针，否则返回 0。'],
  ['if null pointers or invalid cpu, otherwise 0','传入了空指针或 CPU 无效，否则返回 0。'],
  ['if invalid thread id, otherwise 0','线程标识符无效，否则返回 0。'],
  ['when the endpoint is not registered with the instance','端点尚未在该实例上注册。'],
  ['when instance or endpoint is invalid','实例或端点无效。'],
  ['data not found','未找到数据。'],
  ['if not implemented','尚未实现。'],
  ['not implemented','尚未实现。'],
  ['this function is not implemented','函数尚未实现。'],
  ['if not implemented by device driver','设备驱动尚未实现此功能。'],
  ['when not implemented by underlying file system driver;','底层文件系统驱动尚未实现此功能。'],
  ['when invoked on zfp that represents unopened/closed file;','zfp 指向的文件尚未打开或已经关闭。'],
  ['if not supported','不支持此操作。'],
  ['not supported','不支持此操作。'],
  ['api is not enabled','接口未启用。'],
  ['if api is not supported by hardware','硬件不支持此接口。'],
  ['api is not implemented','接口尚未实现。'],
  ['function is not implemented','函数尚未实现。'],
  ['if operation would block','操作会导致阻塞。'],
  ['returned without waiting','未等待即返回。'],
  ['waiting period timed out','等待超时。'],
  ['waiting period timed out, or the semaphore was reset during the waiting period',
    '等待超时，或等待期间信号量被重置。'],
  ['bus is busy','总线忙。'],
  ['@p conn is not a valid @ref bt_conn_type_le connection','conn 不是有效的 BT_CONN_TYPE_LE 连接。'],
  ['@p conn is not a valid @ref bt_conn_type_le or @ref bt_conn_type_br connection',
    'conn 不是有效的 BT_CONN_TYPE_LE 或 BT_CONN_TYPE_BR 连接。'],
  ['hci command buffer is not available','没有可用的 HCI 命令缓冲区。'],
  ['if \x60fs\x60 is null','fs 为空指针。'],
  ['if zms is still not initialized','ZMS 尚未初始化。'],
  ['the spi config is not supported either by the device hardware or the driver software',
    '设备硬件或驱动程序不支持该 SPI 配置。'],
  ['some parameter of the spi_config is invalid','spi_config 中存在无效参数。'],
  ['can controller is not in stopped state','CAN 控制器尚未停止。'],
  ['result is too large','结果过大。'],
  ['address is not available','地址不可用。'],
  ['on failure','操作失败。']
]);

function translatedReason(text) {
  return reasons.get(text.toLowerCase().trim().replace(/\.$/,'')) || '';
}

// Output only localizable facts. Header coordinates, references and the
// "may call from ISR" flag always come from the current project.
function localizedFields(name,signature,comment,tags,fields,chinese) {
  const entry=fields && Object.hasOwn(fields,name) && fields[name];
  const details=entry && entry.key===contractKey(signature,comment) ? entry : undefined;
  const lines=[];
  if (tags?.isr) lines.push(tags.isr.marker);
  if (details?.notes) lines.push(...details.notes);
  const params=new Map();
  for (const [name,direction] of tags?.params || []) {
    params.set(name,direction ? direction+' '+name : name);
  }
  for (const [label,value] of details?.params || []) {
    params.set(label.replace(/^\[[^\]]+\]\s*/,''),label+' '+value);
  }
  for (const param of params.values()) lines.push('@param '+param);
  // Some headers use "@return -EINVAL ..." for the entire result. Keep its
  // translated sentence on the corresponding error, including success cases.
  const single=details?.result && comment.match(/^[@\\]returns?\s+(-E[A-Z][A-Z0-9_]+)\b/m)?.[1];
  const resultCode=single && tags?.errors?.size===1 && tags.errors.has(single) ? single : undefined;
  if (details?.result && !resultCode) lines.push('@return '+details.result);
  const values=new Map();
  // A single translated @return already covers its leading literal (e.g.
  // "0 on success"). Do not add a second, empty field for that literal.
  if (!details?.result) for (const code of tags?.values || []) values.set(code,'');
  if (resultCode) values.set(resultCode,details.result);
  for (const [code,value] of details?.values || []) values.set(code,value);
  for (const error of tags?.errors?.values() || []) {
    error.reason=values.get(error.code) || (chinese ? translatedReason(error.reason) : '');
    values.set(error.code,error.reason);
  }
  for (const [code,text] of values) lines.push(('@retval '+code+' '+text).trimEnd());
  return {lines,brief:details?.brief};
}

module.exports={contractKey,localizedFields};
