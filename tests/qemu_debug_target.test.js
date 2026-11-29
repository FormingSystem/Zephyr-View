'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const {test} = require('node:test');
const {qemu_arguments} = require('../extension/qemu_debug_target');

test('read one Cortex-M image with its board flags and replace only the transport managed by Cortex-Debug',()=>{
  const dir = path.join(process.cwd(),'spaced app'), elf = path.join(dir,'zephyr','zephyr.elf');
  const prefix = '"'+path.join(dir,'sdk','qemu-system-arm')+'" -M lm3s6965evb -cpu cortex-m3 ';
  const command = prefix+'-m 128M -net none -S -gdb tcp::1234 -kernel "'+elf+'"';
  assert.deepEqual(qemu_arguments(command,elf,dir),{machine:'lm3s6965evb',cpu:'cortex-m3',serverArgs:['-m','128M','-net','none']});
  for(const incompatible of [command+' -device loader,file=extra.bin',command+' && another',command+' -M other',
    command.replace(elf,'wrong.elf'),command.replace('cortex-m3','cortex-a9')]) {
    assert.equal(qemu_arguments(incompatible,elf,dir),undefined);
  }
});
