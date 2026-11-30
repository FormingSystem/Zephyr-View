# 独立 GDB 调试器

**简体中文** | [English](gdb-debugger.en.md)

在编程工作室点击 **启动调试**。已构建的受支持 ARM QEMU 目标会读取构建生成的 ELF、GDB、机器型号和 CPU。命中断点或到达 `main` 后可步入、步过、跳出，或继续运行。工作区有显式启动配置时，按该配置选择适配器。

## 从运行或单步中退出

并排阅读源码时，Zephyr View 左栏会显示当前工程的调试会话名。运行中可点 **暂停**。停在断点后，可直接点 **继续**、**逐过程**、**步入** 或 **跳出**。需要选择线程或查看局部变量时，打开编程工作室的 **调用栈** 或 **检查状态**。

直接点 **停止调试**。内置引擎会请求中断 CPU，等 GDB 确认停机后断开并关闭本次启动的 GDB 和模拟器。即使“步过”的函数一直等待信号量，也可以点击停止。启动过程中可取消。无法确认停机时可在调试输出看到原因；对于外接 GDB 服务，断开之后 CPU 的状态还取决于服务器的配置。

## 查看目标状态

在源码行号旁设置断点，暂停后选择线程和栈帧。局部变量、监视表达式、寄存器都以选中帧为准。可用 `&variable` 查看变量的地址，再按地址读取内存。用程序计数器的地址打开反汇编。编译时应带调试信息；优化可能合并源码行或移除变量。使用硬件调试器时可见的线程由服务器提供。

## 在终端操作

要查清谁改写了一个变量，可以在目标暂停时为它设置数据断点。在终端输入 `watchwrite sample_count` 后继续运行。目标支持该观察点时，下次写入会停在相应代码处。输入 `unwatchwrite sample_count` 可移除。对于局部变量，地址只在其生命周期内有效。

准备一个 JSON 文件。将下例中三个工具或产物路径换成本机路径，机器和 CPU 与所编固件保持一致。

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

在扩展源码仓库根目录运行 `node extension/debug/console.js debug-config.json`。在终端输入 `help` 查看命令。以下命令可逐条操作：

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

将断点位置和表达式换成工程实际的符号。运行中输入 `pause` 或按 Ctrl+C 可暂停，输入 `quit` 可直接结束。终端使用 Node.js；其他 DAP 客户端可以通过标准输入输出启动 `node extension/debug/adapter.js`。连接已有的 GDB 服务器时，将请求设为 `attach` 并提供 `gdbTarget`（如 `127.0.0.1:3333`）、`executable` 和 `gdbPath`。外部服务器由其启动者管理。

**简体中文** | [English](gdb-debugger.en.md)
