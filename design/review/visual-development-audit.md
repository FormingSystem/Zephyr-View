# 可视化开发需求评审

**简体中文** | [English](visual-development-audit.en.md)

**评审基线为 0.5.26，提交 `cb40367`。** 这个版本已经可以在图上修改两个线程的栈、优先级和一种并发对象的参数，并将示例编译运行。开发者还不能画出自己的第三个线程，或者把两个队列连接成一条处理流水线。这是独立编程界面首先要补的能力。[线程工作室验收](thread-studio.md)

## 已有能力与缺口

| 历史需求 | 0.5.26 已有依据 | 尚缺的能力或验证 |
| --- | --- | --- |
| 在图上选择应用、板、Kconfig 和设备树 | 工程配置树可展开、搜索、拖动、缩放、回中、全屏和转移到独立窗口。配置片段支持暂存、另存和确认写回。两个 ARM 工程上的串口属性经过重新配置后得到目标值。[配置图](configuration-modules.md) | 基础 DTS 来自工程；复杂数组、phandle 等可查看表达式。按所有 binding 自动生成属性编辑器、展示完整 Kconfig 依赖图仍有缺口。 |
| 在图上编写自己的多线程程序 | 三种练习覆盖消息队列、信号量、互斥量，可选静态或运行时创建。六种组合均在无 west 的 CMake 环境里构建并运行于 QEMU。[固件验收](thread-studio.md) | 练习固定为两个线程、一个对象。无法增删或重命名这些元素，也无法指定同一线程对多个对象执行操作的先后次序。 |
| 保存、重开、继续修改 | 线程草稿能在工作台中保留参数；导出产生新工程，已有同名目录时拒绝覆盖。[导出实现](../../extension/threadStudioHost.js) | 导出的 C 工程没有可再次打开的程序图文件。工程配置页的 `.conf`、`.overlay` 写回能力只针对配置输入。 |
| 从入口理解任务、对象与输入输出 | 可找静态/动态线程，沿直接调用查看实参，跳到源码，从同名对象访问点查看读写者。四类静态诊断附有位置和复核方法。[分析规则](thread-studio.md) | 不完整的预处理条件、跨文件别名或函数指针会留下候选。未实现任意现有 C 工程的可逆图编辑、全程序竞争检测和死锁证明。 |
| 单独看线程与真实调用栈 | Cortex-Debug + QEMU 在接收端断点看到 `consumer_entry`、`z_thread_entry`、`value = 42`。继续执行后清除旧帧。[协议与截图](thread-debug-protocol.md) | 该配置报告一个 CPU 上下文。真机多个 RTOS 线程的身份映射、多镜像同名符号，以及基于 tracing 的调度时间轴与栈峰值，均需独立验证或实现。 |

## 独立编程画布的验收路径

用三个线程区分“编辑节点参数”和“设计程序”。让采样线程向队列 A 发消息，中间线程先从 A 接收再向 B 发送，显示线程从 B 接收。开发者可以从一个小示例开始，也可以增删线程与对象来搭出这张图。

1. 选择线程、内核对象和有方向的操作。在图旁显示对应的 Zephyr API 和线程内的执行顺序。消息队列发送时复制负载，信号量传递许可，互斥锁保护共享资源。三种连线应让使用者看出各自的含义。[消息队列](https://docs.zephyrproject.org/latest/kernel/services/data_passing/message_queues.html) · [信号量](https://docs.zephyrproject.org/latest/kernel/services/synchronization/semaphores.html) · [互斥锁](https://docs.zephyrproject.org/latest/kernel/services/synchronization/mutexes.html)
2. 将一次发送从 A 改接 B，再调整中间线程的操作次序。在 C 预览中检查对象参数、调用和顺序都随之变化。尝试重复命名、引用已删除对象、给信号量添加消息操作，确认能定位问题并防止导出无效工程。
3. 将图保存为副本，关闭并重新打开。核对线程、对象、数值、引用和操作顺序；修改副本后检查原件。导出到新的工程目录，并验证同名目录里已有的手工修改得到保护。
4. 还原一个可运行的图，用工作台的标准 CMake 或 west 流程构建，在仿真器读输出，再从调试器看断点处的真实值。预览中的箭头表示调用关系，线程内的操作有局部顺序；跨线程实际执行次序要靠运行记录核对。
5. 在 1920×1080 的窗口和窄编辑区走同一条路径。常用操作就近可见；折叠代码或属性后画布可利用空出的空间。拖动、缩放和定位选中节点应帮助找回移到视野之外的内容。桌面新窗口和编辑区内的独立页面分别验收。

后续扩充 FIFO、事件、工作队列时，要为每种对象补足所有权、阻塞条件、回调上下文和相应的运行例子。优先保留导出的普通 Zephyr 工程入口，使没有图编辑器的团队成员也能构建、调试和阅读代码。

## 可视化编程与运行回放

程序架构图由左侧组件库、中央画布和右侧检查器协同。可以从 `main`、线程、函数或内核对象进入，再沿所选函数的控制流查看分支、循环和调用。检查器显示应用上下文、参数和对应的 C 源码。消息队列的方向表示数据传递，信号量表示许可的发放或获取。接入外设的步骤由 C 适配函数实现，设备树和 Kconfig 继续由工程配置页维护。

本次验收保存了 `mps2/an386` 的一组 QEMU 固件实录。运行示例在静态线程间发送值 42，接收端在 `scale` 中命中条件并得到 84。程序图和控制台的构建指纹均为 `d6617b87ac27451a`。当前 v2 实录有 18 条事件，其中 `relay` 调用 `scale` 的两条记录给出了输入 42 和返回值 84。历史 v1 实录有 17 条，只在返回时记录这次调用。打开下方交互示例可重复播放并逐步核对源码。播放速度只控制展示间隔。没有时间戳或序号的日志不能证明两次事件的时间差，也不能计算未被日志系统报告的丢失数。[交互示例](visual-program.html?example=firmware) · [程序图](../../extension/examples/visual-program/graph.json) · [当前控制台记录](../../extension/examples/visual-program/console.txt) · [历史日志](../../tests/fixtures/visual-program/v1-console.txt)

安装 VSIX 后，在独立 VS Code 配置中实测了从选择 `relay`、进入 `scale` 控制流、定位 C 函数，到打开单独的固件示例、单步查看收发值和继续播放的完整操作。首次检查发现队列与函数调用、信号量与互斥量的边标签相互遮挡。为同一列的标签错开纵向位置后，用安装包复查了四条边。演示以 1920×1080 录制，包含鼠标轨迹和双语字幕。[观看 20 秒操作演示](../../extension/guides/media/visual-program.gif)

## 0.5.28 并发程序编辑与源码审查

| 评审项 | 在图上如何核对 |
| --- | --- |
| 连线与编排 | 队列与线程的先后选择决定收发方向。右侧展示操作和 API，确认后写入图。已有步骤可连同嵌套分支移到另一个线程、函数或条件块。 |
| 访问端与等待 | 选内核对象或访问步骤，检查每个调用上下文。试删队列的唯一可达发送端，点等待提示返回接收步骤。不可达函数的发送不能解除等待。分支、其他线程及外部 C 带来的执行次序要结合实录判断。 |
| 源码复核 | 在导出图中比对当前 C 与拟生成的 C，确认后应用。文件中已有手工修改或审查后内容发生变化时保留当前源码。由步骤打开实际工程文件时，匹配源码才定位到行。 |

安装版演示使用 1920×1080 画面、可见鼠标和中英字幕。[动手指南](../../extension/guides/visual-program.md) · [操作动图](../../extension/guides/media/program-authoring.gif) · [详细设计与验收](program-designer-details.md)

## 其他历史需求

| 领域 | 已有交付与余项 |
| --- | --- |
| 环境、工作区与构建 | 工作区可识别本地源码、SDK、模块，确认后才保存。支持 west 工作区初始化与修复、独立 CMake、手选目录、工具链及并行任务数。已有离线构建、多架构和多镜像验证。[工作区手册](../../extension/guides/west-workspace.md) · [构建矩阵](adaptive-builds.md) |
| 多版本板库及坏文件隔离 | 七个 Zephyr 3.x/4.x 正式标签在 Ubuntu 24.04 与 Windows Server 2022 对照过官方板表。可保留显式目标、区分相邻 checkout，并显示有问题的标准文件。清单匹配不能代替逐板编译；Windows 10 客户端仍需独立验收。[板库覆盖](catalog-coverage.md) · [自适配清单](standard-adaptation.md) |
| 模块来源、版本和下载 | 支持工作区清单、官方在线搜索、个人 Git 和本地目录。可核对清单 revision、本地检出和同步目标，再按项或批量同步。HC32F4A0 用 `cmsis_6` 和 `hal_xhsc` 构建过；对任意板自动推导全部必需模块、列出所因并按清单版本下载，仍无完整验收。[使用手册](../../extension/README.md) · [HC32 与其他架构](multi-board-build.md) |
| 工具部署、烧写与探针 | 已有探针列表、选目录、检测、官方下载和部分工具部署。烧写计划取当前构建产物；sysbuild 可选择镜像。厂商驱动安装、真实 USB 探针写入目标板和完整 SDK 下载仍有实机覆盖缺口。[烧写验收](installation-and-flashing.md) |
| 双语、安装与分发 | 独立扩展使用 Apache-2.0，手册和设计文档支持中英文，提供带鼠标指引的 1080p 动图。0.5.26 的六项托管平台检查通过。2026-11-26 查得公开 GitHub Release 和标签各一个，均为 `v0.5.23`。Marketplace 按扩展清单中的完整标识精确查询返回零项，当日未确认可从市场搜索安装。早期 zephyr-ide 上游合并属于原项目的评审历史。[入门手册](../../extension/GETTING_STARTED.md) · [0.5.26 流水线](https://github.com/FormingSystem/Zephyr-View/actions/runs/45810801260) · [GitHub Releases](https://github.com/FormingSystem/Zephyr-View/releases) · [市场扩展标识](../../extension/package.json) |

## 工程源码与调用栈验收（0.5.39）

旧版独立窗口缩到 650 × 521 时，点击调用点后，源码从纵向第 1069 像素才开始显示。新版在窄窗切到目标行，返回关系图时恢复原选择，宽窗保留可调分隔线。编辑使用 VS Code 文档工作副本。源码解析按文档版本跟随输入，点击保存才请求写入文件。[操作动图](../../extension/guides/media/program-source-workflow.gif)

用含 C、C++ 类外成员函数的 Zephyr 应用验证两条路径。静态分析能从调用点定位到实现，跨文件定义沿用 VS Code 当前语言服务，多个目标列在原处供选择。调试时在 QEMU 的 Cortex-M4 上运行同一应用，用 GDB 暂停在 `c_sensor_read`，从真实调用栈选择 `pipeline_run` 后，源码窗定位到 C++ 文件第 43 行。编辑后的应用通过 CMake 重编译和链接。[实拍](../../extension/guides/media/studio-call-stack.png) · [VS Code 定义查询](https://code.visualstudio.com/api/references/commands) · [调试适配器协议](https://microsoft.github.io/debug-adapter-protocol/specification)

**简体中文** | [English](visual-development-audit.en.md)
