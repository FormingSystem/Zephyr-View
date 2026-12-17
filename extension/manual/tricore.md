# TriCore AURIX 开发指南

**简体中文** | [English](tricore.en.md)

<!--
SPDX-FileCopyrightText: Copyright (c) 2026 Infineon Technologies AG,
SPDX-FileCopyrightText: or an affiliate of Infineon Technologies AG. All rights reserved.
SPDX-FileCopyrightText: Copyright (c) 2026 Linumiz

SPDX-License-Identifier: Apache-2.0
-->

## 概览

本章介绍 Zephyr 对英飞凌 TriCore AURIX 架构的支持现状，以及在 AURIX 平台上开发 Zephyr 应用时需要了解的架构特性。

[TriCore](https://www.infineon.com/cms/en/product/microcontroller/32-bit-tricore-microcontroller/) 是面向实时嵌入式系统的 32 位微控制器与数字信号处理器（DSP）统一架构。它在单个内核中结合了微控制器的实时响应能力、DSP 的计算能力和精简指令集计算机（RISC）的高效加载与存储能力。

Zephyr 已适配两个 AURIX SoC 系列。

- [AURIX TC3xx](https://www.infineon.com/products/microcontroller/32-bit-tricore/aurix-tc3xx) 采用 TC1.6.2P 指令集架构（ISA）。
- [AURIX TC4x](https://www.infineon.com/products/microcontroller/32-bit-tricore/aurix-tc4x) 采用 TC1.8P 指令集架构。

目前这两个系列都仅支持 [QEMU 仿真板](#qemu-仿真板)。

## 主要功能支持情况

| 类别 | 功能 | TC3xx | TC4x |
| --- | --- | --- | --- |
| 架构 | 指令集版本 | TC1.6.2P | TC1.8P |
| 操作系统 | 单线程内核 | 支持 | 支持 |
| 操作系统 | 多线程内核 | 支持 | 支持 |
| 操作系统 | 用户空间 | 不支持 | 不支持 |
| 中断处理 | 常规中断（软件 ISR 表） | 支持 | 支持 |
| 中断处理 | 嵌套中断 | 支持 | 支持 |
| 中断处理 | 动态中断 | 支持 | 支持 |
| 中断处理 | 直接中断 | 不支持 | 不支持 |
| 中断处理 | CPU 空闲 | 支持 | 支持 |
| 内存保护 | 内存保护单元（MPU） | 不支持 | 不支持 |
| 定时器 | 系统定时器（STM） | 支持 | 支持 |
| 缓存 | 指令缓存和数据缓存控制 | 不支持 | 不支持 |
| 浮点运算 | 单精度浮点单元（FPU） | 支持 | 支持 |
| 浮点运算 | 双精度浮点单元（FPU） | 不支持 | 支持 |
| 多处理 | 对称多处理（SMP） | 不支持 | 不支持 |
| 多处理 | 非对称多处理（AMP） | 不支持 | 不支持 |

## 架构

### 寄存器

TriCore 提供 32 个通用寄存器（GPR），其中包括 16 个 32 位数据寄存器（`D[0]` 至 `D[15]`）和 16 个 32 位地址寄存器（`A[0]` 至 `A[15]`）。此外，程序计数器（PC）、程序状态字（PSW）和前一上下文信息寄存器（PCXI）共同记录处理器的核心系统状态。

部分地址寄存器和数据寄存器有专门的用途。

| 寄存器 | 用途 |
| --- | --- |
| `A[10]` | 栈指针（SP） |
| `A[11]` | 返回地址（RA） |
| `A[0]`、`A[1]`、`A[8]`、`A[9]` | 全局地址寄存器 |
| `D[15]` | 隐式数据寄存器 |
| `A[15]` | 隐式基址寄存器 |

TC4x 的 TC1.8P 内核实现了虚拟机监控器扩展，启动时进入虚拟化模式。若 SoC 选中了 `CONFIG_CPU_HAS_TRICORE_VIRTUALIZATION`，启动代码会将控制权移交给默认虚拟机。

### 上下文保存区（CSA）

TriCore 通过硬件在上下文保存区（CSA）中保存和恢复上下文。每个 CSA 占用 64 字节，按 64 字节边界对齐。各个 CSA 组成两条链表。

- **空闲上下文链表（FCX）** 汇集所有可用的 CSA。
- **前序上下文链表（PCX）** 串联当前执行路径上已保存的上下文。

寄存器分为上下两组，分别构成上半部和下半部上下文。

- **上半部上下文** 包括 `A[10]` 至 `A[15]`、`D[8]` 至 `D[15]`、PSW 和 PCXI。发生中断、陷阱或函数调用时，硬件会自动保存这一组寄存器。
- **下半部上下文** 包括 `A[2]` 至 `A[7]`、`D[0]` 至 `D[7]`、`A[11]` 和 PCXI。软件通过 `SVLCX` 或 `BISR` 指令显式保存这一组寄存器。

因此，在切换上下文、进入中断或调用函数时，软件无需逐个将寄存器压栈和出栈。

Zephyr 使用包含 `CONFIG_TRICORE_CSA_COUNT` 个元素的静态数组作为 CSA 池。`arch/tricore/core/reset.S` 中的启动代码将所有 CSA 串入空闲链表，并设置 FCX 和 LCX 寄存器。LCX 指向距链表末尾还有 `CONFIG_TRICORE_CSA_FCD_RESERVE` 个条目的位置。这样，触发空闲上下文链表即将耗尽（FCD）陷阱时，处理程序仍有足够的 CSA 来报告故障并中止线程。

## 操作系统功能

### 线程

#### 线程栈对齐

TriCore 上的 Zephyr 线程栈按 8 字节对齐（`ARCH_STACK_PTR_ALIGN = 8`），符合嵌入式应用二进制接口（EABI）对栈指针的要求。

#### 栈指针

TriCore 只有一个栈指针寄存器 `A[10]`。`PSW.IS` 位指示处理器当前使用线程栈还是中断栈。进入中断或陷阱时，若 `PSW.IS == 0`，硬件会将中断栈指针寄存器（ISP）的值载入 `A[10]`，并设置 `PSW.IS = 1`。

在 Zephyr 中，所有异常和中断共用一个中断栈。`CONFIG_ISR_STACK_SIZE` 控制中断栈的大小。

### 线程上下文切换

上下文切换通过 `SYSCALL` 指令完成。`arch_switch()` 执行 `syscall 1`，使处理器在特权模式下进入系统调用陷阱处理程序。处理程序先保存下半部上下文，再调用 `z_tricore_switch()` 完成两步操作。

1. 将当前 PCXI 的值保存在即将切出的线程中。该值指向这个线程的 CSA 链表头。
2. 载入即将切入的线程的 PCXI 值，然后返回。

随后，处理程序用 `RSLCX` 恢复新线程的下半部上下文，再执行 `RFE` 返回，同时恢复其上半部上下文。

如果线程中止了自身，内核会通过 `to_reclaim` 将该线程交给处理程序。切换完成后，处理程序会将该线程的 CSA 链归还给空闲链表。

中断上下文也可以触发线程切换。最外层中断返回后（`nested == 0`），若没有更高优先级的中断等待处理（`ICR.PIPN == 0`），`_isr_wrapper` 就会请求调度器选出下一个线程。

相关实现位于 `arch/tricore/core/switch.S`、`arch/tricore/core/syscall_wrapper.S` 和 `arch/tricore/core/isr_wrapper.S`。

### 中断处理

#### 中断优先级

TriCore 最多支持 255 个中断优先级。每个中断源在中断路由器（IR）中都有对应的服务请求控制寄存器（SRC），用于设置服务请求优先级编号（SRPN）。中断控制寄存器（ICR）保存当前 CPU 优先级编号（CCPN）和待处理中断优先级编号（PIPN）。

当 `ICR.IE == 1` 且 `PIPN > CCPN` 时，处理器响应中断。

进入中断时，硬件依次执行以下操作。

1. 将上半部上下文保存到一个 CSA 中。
2. 设置 `PCXI.PIE = ICR.IE` 和 `PCXI.PCPN = ICR.CCPN`。
3. 设置 `ICR.CCPN = ICR.PIPN` 和 `ICR.IE = 0`。
4. 如果当前尚未使用中断栈，将 ISP 的值载入 `A[10]`。
5. 跳转到地址为 `BIV + 32 * PIPN` 的中断向量入口。

Zephyr 提供 256 个中断向量入口，间距为 32 字节。每个入口都先保存下半部上下文，再跳转至 `_isr_wrapper`。该函数从中断路由器中读取当前中断号，通过软件中断服务例程（ISR）表分派中断。它在调用处理程序之前重新使能中断，允许更高优先级的中断嵌套执行。

从中断返回（`RFE`）时，硬件恢复上半部上下文，并根据 PCXI 恢复先前的 ICR 状态。

中断向量定义在 `arch/tricore/core/vectors.c` 中。

#### 锁定和解锁中断

`arch_irq_lock()` 将当前 ICR 值作为锁定状态值返回，并执行 `DISABLE` 指令清除 `ICR.IE`。如果传给 `arch_irq_unlock()` 的状态值中 `ICR.IE` 位为 1，该函数就会执行 `ENABLE`。

#### 动态中断

启用 `CONFIG_DYNAMIC_INTERRUPTS` 后，可以在运行时通过软件 ISR 表将中断连接到相应的处理程序。

### CPU 空闲

`arch_cpu_idle()` 使能中断，`arch_cpu_atomic_idle()` 则根据传入的状态值恢复中断状态。两者随后都执行 `WAIT` 指令，内核在下一次中断到来时唤醒。

相关实现位于 `arch/tricore/core/cpu_idle.c`。

### 陷阱处理

TriCore 定义了 8 类陷阱。各陷阱向量的间距为 32 字节，通过陷阱向量基址寄存器（BTV）寻址。

| 类别 | 陷阱及原因 |
| --- | --- |
| 0 | 内存管理单元（MMU）陷阱 |
| 1 | 内部保护陷阱，包括特权指令、内存保护和全局寄存器写保护 |
| 2 | 指令错误，包括非法或未实现的操作码、无效操作数、对齐错误和无效的本地内存地址 |
| 3 | 上下文管理异常，包括空闲上下文即将耗尽和调用深度溢出 |
| 4 | 系统总线和外设错误 |
| 5 | 断言陷阱 |
| 6 | 系统调用（`SYSCALL` 指令） |
| 7 | 不可屏蔽中断（NMI） |

Zephyr 将第 0 至 5 类和第 7 类陷阱交给 `z_tricore_fault()` 处理。该函数记录陷阱类别、陷阱标识号（TIN）和寄存器转储信息，随后调用 `z_fatal_error()`。发生空闲上下文链表下溢（FCU，第 3 类，TIN 为 4）时，系统已无可用的 CSA 来处理陷阱，处理器内核将停机。

第 6 类系统调用陷阱用于切换上下文（`syscall 1`）、引发异常（`syscall 2`）和中断卸载（`syscall 3`）。

相关实现位于 `arch/tricore/core/fatal.c` 和 `arch/tricore/core/vectors.c`。

### 浮点运算

TriCore 的浮点单元（FPU）集成在数据通路中，直接使用 `D[0]` 至 `D[15]` 数据寄存器，没有独立的浮点数据寄存器。FPU 的舍入模式和异常标志保存在 PSW 中。发生中断、陷阱和函数调用时，PSW 随上半部上下文一起保存和恢复。

FPU 的陷阱控制寄存器和捕获寄存器（`FPU_TRAP_CON` 及其后的 `FPU_TRAP_*` 寄存器）不属于上下文。Zephyr 未启用 FPU 陷阱，因此线程需要的浮点状态均已保存在上下文中，多线程应用无需额外处理。

- TC3xx（TC1.6.2P）支持符合 IEEE 754 标准的单精度浮点运算。
- TC4x（TC1.8P）支持符合 IEEE 754 标准的单精度和双精度浮点运算。

## 工具链

TriCore 移植使用英飞凌提供的 [AURIX GCC](https://softwaretools.infineon.com/assets/com.ifx.tb.tool.aurixgcc) 11.3.1 工具链构建。

```sh
export ZEPHYR_TOOLCHAIN_VARIANT=tricore
export TRICORE_TOOLCHAIN_PATH=/path/to/tricore-gcc
```

`TRICORE_TOOLCHAIN_PATH` 的默认值为 `/opt/toolchains/tricore-elf`。

> **注意**　Zephyr SDK 不包含 TriCore 工具链。

## 支持的开发板

### QEMU 仿真板

| 开发板 | SoC | 指令集架构 |
| --- | --- | --- |
| `qemu_tc3x` | TC39x | TC1.6.2P |
| `qemu_tc4x` | TC4Dx | TC1.8P |

TriCore AURIX 版 QEMU 由 [linumiz/qemu-aurix](https://gitlab.com/linumiz/infineon/release/qemu-aurix) 仓库维护，增加了对 AURIX 外设的仿真支持。有关如何配置仿真环境和运行应用，请参阅相应的开发板文档。

## 驱动程序

TriCore 移植提供以下外设驱动。

| 驱动程序 | TC3xx | TC4x |
| --- | --- | --- |
| 中断路由器（IR） | 支持 | 支持 |
| 系统定时器（STM） | 支持 | 支持 |
| UART（ASCLIN，仅支持轮询模式） | 支持 | 支持 |

## 架构参考资料

- [TC1.8 架构手册，第 1 卷](https://www.infineon.com/assets/row/public/documents/10/44/infineon-infineon-tricore-tc1.8-architecture-usermanual-en.pdf)
- [TC1.8 架构手册，第 2 卷](https://www.infineon.com/assets/row/public/documents/10/44/infineon-tricore-tc1.8-architecture-volume2-usermanual-en.pdf)
- [TC1.6 架构手册，第 1 卷](https://www.infineon.com/assets/row/public/documents/10/44/infineon-aurix-architecture-vol1-usermanual-en.pdf)
- [TC1.6 架构手册，第 2 卷](https://www.infineon.com/assets/row/public/documents/10/44/infineon-aurix-architecture-vol2-usermanual-en.pdf)

## 维护者与协作者

Zephyr 的 TriCore AURIX 架构移植处于**持续维护**状态。

维护者和协作者名单见 `MAINTAINERS.yml` 中的 `TriCore arch` 和 `Infineon AURIX Platforms` 两个条目。

**简体中文** | [English](tricore.en.md)
