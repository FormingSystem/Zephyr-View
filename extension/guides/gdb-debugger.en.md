# Standalone GDB debugger

[简体中文](gdb-debugger.md) | **English**

Select **Start debugging** in Programming Studio. For a supported ARM QEMU target, the automatic configuration uses the ELF, GDB, machine and CPU from the selected build. At a breakpoint or `main`, step in, step over, step out or continue. An explicit workspace launch configuration uses its selected adapter.

## Stop from a run or step

When reading source, the Zephyr View sidebar shows the current project's debug session. Select **Pause** while the target is running. At a breakpoint, select **Continue**, **Step over**, **Step into** or **Step out** directly in the sidebar. To choose a thread or inspect local variables, open **Call stack** or **Inspect state** in Programming Studio.

Select **Stop Debugging**. The built-in engine interrupts the CPU, waits for GDB to confirm the halt, then disconnects and closes the GDB and emulator processes it started. Stop also works while stepping over a function blocked on a semaphore. You can cancel during startup. Debug output reports an unconfirmed halt. When using an external GDB server, its configuration determines the CPU state after disconnection.

## Inspect the target

Set a breakpoint in the editor gutter. Once stopped, select a thread and stack frame to inspect locals, watches and registers. Evaluate `&variable` to get its address and read the memory there. Use the address in the program counter to view disassembly. Build with debug information. Optimization can merge source lines or eliminate variables. A hardware target exposes the threads reported by its server.

## Use the terminal

To find the code that modifies a variable, set a data breakpoint while stopped. In the terminal, enter `watchwrite sample_count` and continue. On a target that supports the watchpoint, the next write stops execution at the corresponding code. Use `unwatchwrite sample_count` to remove it. A local variable's address is valid only during its lifetime.

Create a JSON file. Replace the three executable paths below with paths on your machine, and match the machine and CPU to the firmware.

```json
{
  "request": "launch",
  "servertype": "qemu",
  "machine": "mps2-an386",
  "cpu": "cortex-m4",
  "executable": "C:/work/app/build/zephyr/zephyr.elf",
  "gdbPath": "C:/sdk/bin/arm-zephyr-eabi-gdb.exe",
  "serverpath": "C:/sdk/hosttools/qemu/qemu-system-arm.exe",
  "runToEntryPoint": "main"
}
```

From the extension repository root run `node extension/debug/console.js debug-config.json`. Type `help` for the command list. For example, enter these commands one at a time:

```text
bt
break C:/work/app/src/main.c:24
continue
locals
print &sample_count
regs
next
quit
```

Use a breakpoint location and expression from your program. While running, type `pause` or press Ctrl+C to interrupt, or type `quit` to end the session. The terminal frontend uses Node.js. Other DAP clients can start `node extension/debug/adapter.js` over standard input and output. To use an existing GDB server, set the request to `attach` and supply `gdbTarget` (such as `127.0.0.1:3333`), `executable` and `gdbPath`. The external server remains under its owner's control.

[简体中文](gdb-debugger.md) | **English**
