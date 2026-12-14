# Zephyr View 入门：从安装到第一份固件

**简体中文** | [English](GETTING_STARTED.en.md)

第一次使用时，先完成一次现成开发板的构建。得到固件后，再换模块、改配置或加入自己的硬件。示例和动图随扩展安装。已打开工程时，点击左栏的**使用手册**可重读本页。

点 VS Code 活动栏的 **Zephyr View**，侧栏只读取当前工程和目标，保留正在编辑的文件。点侧栏的**打开构建页**，工作台会探测构建环境，供你选择应用、开发板、构建方式和工具链。顶栏的**工作区**管理工具与 west 环境，**工程配置**打开 Kconfig 和设备树，**模块**管理工程依赖。切换页面会复用工作台。空窗口可在左栏点**打开文件夹…**。

![从侧栏打开当前应用的构建表单](guides/media/workbench-native-build-zh.png)

## 先准备一个可以修改的副本

在 VS Code 按 `F1`，运行 **Zephyr View: 复制入门示例…**，选择一个可写目录，然后点 **在新窗口打开示例**。生成的 `zephyr-view-examples` 中包含以下练习。

- `onboarding/app` 是要编译的应用，`onboarding/modules/greeting` 是可以接进应用的独立库。
- `hardware-port` 是一个完整的树外硬件包，导出一块教学板和一颗 Cortex-M3 教学 SoC。
- `visual-program` 包含可编辑的示例程序图和 QEMU 控制台记录。在程序设计器点击「播放固件示例」即可并排对照节点和运行值。

## 我接下来该点哪里？

| 你现在要做什么 | 工作台入口 | 完成时能看到什么 |
| --- | --- | --- |
| 在图上编写程序、追踪消息 | 编程工作室 → 新建程序设计…，然后点击设计工具栏的「播放固件示例」 | 单步查看发送、接收和函数返回值。用「新建设计 → 枚举与位标志」练习自定义类型，在手写 C 文件中打开「实时 C 源码图」。[程序设计器动图与练习](guides/visual-program.md) |
| 创建双线程示例，跟踪一个数值 | 编程工作室 → 并发分析 → 打开完整并发报告 → 编程草稿，随后进入工程分析和暂停栈 | 从队列接收端的源码追到调试器里的 `value = 42`。[线程练习](guides/threads.md) |
| 初始化、打开或修复 west 工作区 | 工作区 → west 工作区 | 显示正确的工作区根和清单文件。[工作区操作动图与手册](guides/west-workspace.md) |
| 用现成源码和 SDK 编译应用，或改用另一套编译器 | 工作区核对工具，构建页选择构建方式和目标编译器 | `CMakeCache.txt` 中的 `CMAKE_C_COMPILER` 指向实际使用的编译器。[编译器接入示例与动图](guides/cmake-integration.md) |
| 把本地库加入工程，按选项决定是否编译 | 模块 → 选择目录，再在工程配置中编辑 Kconfig | 选项启用后，`greeting.c` 出现在编译命令中。模拟器里能看到输出改变。[本地模块与编译选项练习](guides/cmake-integration.md) |
| 让选板列表识别自己的板和 SoC | 模块页加入硬件包，构建页选择目标 | `view_lab/view_m3` 出现在列表中，生成的 DTS 对应这块板。[板包和 SoC 移植示例与动图](guides/hardware-port.md) |

## 第一次构建

1. 进入 **Zephyr View → 工作区环境**。核对检测到的 Zephyr 源码、SDK 和 Python。已有工具可以指定本地位置；缺少的组件可在「环境搭建」中逐项补齐。确认工具和构建配置属于你正在使用的工程。
2. 在**构建**表单选择 **west** 或 **CMake**。在**应用目录**行点**浏览…**选择 `onboarding/app`，或点**搜索…**从已发现的应用中选择。用目录区分同名应用。
3. 在 **开发板与 CPU → 选择目标** 中输入 `mps2/an386` 并点选匹配项。**当前** 标记表示正在使用的目标。查找多核板时，可将板名和 CPU 分词输入，例如 `nrf5340dk cpunet`，再核对结果中的修订号和限定符。也可以用方向键定位、回车选择。若工程通过别名指定了列表外的板，输入完整名称并点 **使用此 BOARD**。
4. 在 **构建目录** 选择新目录，例如 `build/first`。展开 **目标编译器** 核对编译器名称与可执行文件。独立 CMake 所需的本地模块见[离线示例](guides/cmake-integration.md)。
5. 点击 **配置**，成功后点击 **构建**。如果有缺项，按页面提示补齐后重试。构建成功后展开 **构建产物**，查看 `zephyr/.config` 中的板和架构，以及 `zephyr/zephyr.dts` 中的硬件。固件为 `zephyr/zephyr.elf`。要观察串口输出，可按编译器手册用 QEMU 运行示例。

以后切换板或工具链时，在同一页换目标，然后选新的构建目录再配置。要启用多镜像 Sysbuild 或调整宿主机的并行编译任务数，展开 **构建选项**。第一次构建可以保留自动并行。

![在构建页搜索开发板并选择带 SoC 限定符的目标](media/guide/board-picker.gif)

### 选择配置文件和合并顺序

展开 **设备树与应用配置**，先核对自动识别的文件。需要更换时，在对应字段点 **从列表选…**，在字段下方搜索文件名或路径。板级 DTS 选一份，应用的 Kconfig 片段和设备树 overlay 均可多选。用 **合并顺序** 中的上下箭头调整先后，例如让 `prj.conf` 排在 `profiles/debug.conf` 前面。再次编辑已有顺序可点 **调整顺序…**。

点 **应用** 保存当前目标的构建输入，下次配置会按所列顺序读取文件。**取消** 放弃这次选择。若文件在扫描范围以外，点 **浏览…** 打开系统文件选择器。要重新交给工程决定，点 **恢复工程设置**。这些操作选择传给 Zephyr 的文件，源文件内容保持原样。

![在构建页按目录选择同名 Kconfig 片段，调整合并顺序并应用](media/guide/build-input-files.gif)

## 从构建页启动调试

工程有多套调试方案时，在构建页 **调试** 旁的 **启动配置** 中选择要用的一套。选择会与左栏 **当前目标** 同步。在中央页面点 **调试**，或打开源码后从左栏启动，都会使用当前选择。工程只有一套配置时，点 **调试** 即可启动。

工程还没有启动配置时，点 **自动调试**。例如，构建好 `mps2/an386` 后，内置调试器会从该构建读取 ELF 和 ARM GDB，启动 QEMU 并运行到 `main`。运行中可以直接点**停止调试**。使用 HC32F4A0 实板时，插件按板级 runner 和 SWD 探针核对板上镜像，匹配后通过 Cortex-Debug 附加。串口用于查看固件输出。缺少构建产物或工具时，提示会列出需处理的项目。[独立调试与终端操作](guides/gdb-debugger.md)

UYUP-RPI-A 使用板载 CMSIS-DAP。一个窗口接多套硬件时，可在当前工程设置 `zephyrWorkbench.debugSerialPort` 为板载串口（如 `COM6`），或用 `zephyrWorkbench.debugProbe` 登记 `cmsisdap:<USB 序列号>`。重新插拔后，插件会核对探针身份。

## 改一个配置，确认它进了固件

打开 **工程配置**，展开 **Kconfig 软件配置**。在已接入 greeting 模块的工程中搜索 `ONBOARDING_GREETING`，双击符号、选择启用并将改动加入草稿。先看差异，然后选择「另存副本」或写回所选的应用配置文件。若另存了片段，需要回到构建页将它加入本次构建，或者按手册设置 `EXTRA_CONF_FILE`。

重新配置并构建后，`zephyr/.config` 应包含 `CONFIG_ONBOARDING_GREETING=y`。如果选项没有出现，先检查生成的 `zephyr_modules.txt` 是否列出模块，然后核对当前应用、板和 Kconfig 依赖。想学习驱动和外设，可在同一张图里展开 **设备树**，选择节点修改 overlay 草稿，保存后在 `zephyr/zephyr.dts` 核对。选板后，Zephyr 会自动加载它的基础 DTS。

点击画布下沿的 **Kconfig** 或 **设备树覆盖** 即可打开对应编辑器。点击 **配置草稿** 可核对所选文件的修改。拖动面板上边线可调整高度。使用键盘时，按 Tab 聚焦分隔线，用 ↑ 或 ↓ 调整，Enter 恢复自动高度。在面板内按 Esc 收起并回到对应按钮。「在新窗口配置」可把同一张图放到第二块显示器。

![配置图中展开节点、定位属性并编辑草稿](media/guide/configuration-map.gif)

[在线完整手册](https://github.com/FormingSystem/Zephyr-View/blob/main/extension/README.md) · [Zephyr 官方入门指南](https://docs.zephyrproject.org/latest/develop/getting_started/index.html)

**简体中文** | [English](GETTING_STARTED.en.md)
