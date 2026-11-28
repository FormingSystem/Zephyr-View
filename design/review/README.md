# Zephyr View 逐项设计与评审

**简体中文** | [English](README.en.md)

从 Zephyr View 左栏打开**编程工作室**，编排线程、函数和信号，在图上编辑行为并回放固件传递的值。[操作指南与 1080p 动图](../../extension/guides/visual-program.md)

[源码 UML 类图的设计与验收](source-class-diagram.md) · [UML 建模与插件选型](uml-modeling.md)

[0.5.28 程序设计器详细设计与验收](program-designer-details.md) · [安装版连接、移动与检查操作演示](../../extension/guides/media/program-authoring.gif)

[程序设计与历史需求核对](visual-development-audit.md) · [打开可交互的程序设计器](visual-program.html?example=firmware)

[工程分析设计评审：从应用入口到线程、函数和数据流](thread-analysis.md) · [双线程交互样例](thread-analysis-preview.html)

[线程工作室交互初稿](thread-studio-draft.md) · [详细设计和验收矩阵](thread-studio.md) · [调试适配器验证](thread-debug-protocol.md)

[新手工作流、布局与模块职责评审](onboarding.md)

[0.5.17 缺失组件安装向导、跨平台适配和安装包搬迁验证](platform-support.md)

[0.5.16 全量评审和验证：组件安装、探针驱动、固件烧写与界面职责](installation-and-flashing.md)

[安装版使用手册](../../extension/README.md) · [交互原型](../index.html#workspace) · [当前安装包与版本](../../README.md) · [本机选择器与识别](local-selection.md)

本轮先审查再按模块实施，首项是构建页。后续模块的复现步骤、现有能力和逐项验收条件见[工作区、配置图、模块与调试侧栏评审](module-refinement.md)。

开发板与编译器的默认匹配、手动改选、树外板目录和实机构建结果见[目标编译器验收](environment-workspace-build.md#0510-目标编译器)。

## 打开工作台后如何走

| 入口 | 先看到什么 | 接下来怎么做 | 决定布局的原因 |
| --- | --- | --- | --- |
| 构建 | 应用、板与 CPU、构建目录、构建变量 | 就地选择目标，比较本次参数和上次缓存，配置、构建并查看生成文件。 | 快速确认要编译的目标和待生效的修改。 |
| 工作区（首次打开） | 当前目录、构建方式、环境搭建 | 检查工具、源码、工具链与进程变量的来源，需要 west 时定位到下方的工作区与清单。 | 用户能在一处确认工程所用的环境。CMake 应用也可完整使用环境区。 |
| 工程配置 | 当前目标、配置图 | 点图中的对象 → 到图下方的检查器编辑 → 对照草稿 → 保存 → 重新配置确认效果。 | 图用来确定修改对象；编辑所需的宽度完整留给检查器。专注和新窗口复用同一工程上下文。 |
| 模块 | 上方搜索并勾选待选模块，下方核对已选模块 | 从本工作区清单、官方在线搜索、自有 Git 地址或本地目录选来源 → 核对版本 → 单项或批量同步。 | 工作区清单记录“可取得哪些仓库”；应用和板的需求另有证据。三种版本按工程要求、本地检出、本次目标从上到下核对。 |
| VS Code 左侧调试目标 | 应用、目标板、构建目录、运行器与会话 | 选择调试配置；使用原生调试功能查看变量、断点和调用栈。 | 编辑器、终端和调试侧栏各自可调尺寸。中央页面内省去重复的侧栏开关。 |

“工作区”在界面上指当前 VS Code 工程的配置入口；其中的 **west 工作区** 是有 `.west/config` 的具体工程对象。环境设置按本插件当前实现保存在相应 VS Code 工作区范围。切换应用时不能把工作区覆盖误读成独立的应用配置。Zephyr 的文档分别说明了应用构建和 west 的工作区模型。单页合并与纵向布局是本产品的设计决定。[Zephyr 应用开发](https://docs.zephyrproject.org/latest/develop/application/index.html) · [West workspaces](https://docs.zephyrproject.org/latest/develop/west/workspaces.html)

0.5.4 已用 Windows 的中英文 VS Code 验证环境来源、构建缓存和重新配置后的值。[安装验收及两张实机截图](environment-workspace-build.md#054-安装验收)

0.5.5 验证构建方式选择、可配置与可构建状态、全部已识别缺项的修复入口，以及分屏时按比例调整的表单。[布局与实机验收](workbench-debug.md#配置面板的宽度与构建入口)

0.5.6 核对按开发板自动选择设备树、自动采用应用覆盖文件，以及这两种输入在工程配置中的显示。[设备树实测](configuration-modules.md#056-板级设备树与可选覆盖)

0.5.7 将实际 DTS 放到板选择器下方，Kconfig 编辑可从构建页和侧栏直接打开。[选板与配置入口](configuration-modules.md#057-选板与配置入口)

## 50 项功能的人工评审入口

0.5.15 按 Zephyr 官方规则逐项检查了目标发现、架构、工程默认值、多文件合并和 sysbuild。[标准适配检查清单与验证范围](standard-adaptation.md)

0.5.14 的构建输入支持自动识别、候选搜索、系统文件选择及有序合并。并行任务数取自宿主机，和板的 CPU 目标分别选择。[跨架构构建与恢复测试](multi-board-build.md) · [Windows VS Code 截图](installed/configuration-inputs-0.5.14.png)

每个编号对应专项文档中的一行，列出设计依据、当前行为与可重复的验收操作。勾选框留给评审者。验收时记录编号、系统和语言、Zephyr 版本、west 或 CMake、输入工程、观察结果；失败项附上可复现操作和预期结果。

- [ ] **ENV-01～06**　工具发现、Python 与 west、本地源码、SDK 与交叉编译、变量来源及作用域、联网与离线环境准备。[环境搭建](environment-workspace-build.md)
- [ ] **WS-01～05**　目录发现、有效清单、工作区初始化、更新与解除关联。先用独立 CMake 应用，再用 west 工作区各走一次。[工作区](environment-workspace-build.md)
- [ ] **BUILD-01～08**　应用、板与 CPU、构建目录、参数优先级、生成器、任务、生成文件和多镜像。把命令与缓存实际值对照。[构建](environment-workspace-build.md)
- [ ] **C01～C08**　配置图、输入和生成结果、Kconfig、设备树、隔离草稿、保存与冲突。用已有文件修改一项，保存前核对磁盘内容。[工程配置](configuration-modules.md)
- [ ] **M01～M08**　模块来源、识别证据、选择原因、提交版本、离线与批量同步。用固定 SHA 和可移动分支各复核一次。[模块](configuration-modules.md)
- [ ] **UI-01～10**　工作台入口、纵排、键盘、鼠标、窄窗、主题、缩放、图和教学。[工作台与显示](workbench-debug.md)
- [ ] **DBG-01～05**　调试目标、快捷操作、构建对应关系、启动调试和能力边界。[调试](workbench-debug.md)

### 三条有判别力的验收路径

1. **全离线、没有 west**。打开独立应用，选择已经准备的 Zephyr 源码、Python 与 SDK，直接用 CMake 选板、配置并构建。检查任务命令、生成的 `.config`、`zephyr.dts` 和 ELF。离线自动准备缺失工具及 wheels 另行评审。
2. **清单固定版本，远端已有其他提交**。比较工程要求、本地 HEAD 和本次目标，预览后只同步一项。断网再次打开时仍应区分“与固定 SHA 一致”和“远端分支最近何时检查”。对本地有未提交改动的模块单独验收保护行为。
3. **同一工程，变更板或应用**。保存一份自定义 CMake 参数，切换目标，再从配置图修改一个 Kconfig 显式赋值。确认选择器没有覆盖附加参数、旧构建产物没有混入、保存前原文件没有变化。最后以重新配置后的 Zephyr 输出核对有效值。

## 优先打磨哪些地方

| 优先级 | 审查发现 | 关闭条件 |
| --- | --- | --- |
| 高 | 自动选择全部必要模块仍缺证据链；单看清单不能判定某应用需要旧 cmsis 或 cmsis_6。 | 对当前 checkout、板与配置定位实际声明或构建依据；示例工程可追溯“谁依赖谁”和采用的 revision，换板可撤销原推断，同时保存手动选择。 |
| 高 | 可手工指定现成工具，离线包安装、SDK 架构和 Python 依赖完整性还未打通。 | Windows、Linux 分别用空环境、已有环境、无网络和缺包场景复验；显示检测证据、安装输入和可执行的下一步。 |
| 高 | 配置图能改片段，但完整 Kconfig 依赖和带 binding 的设备树属性需要从当前构建模型获取。 | 对照 menuconfig、最终 `.config`、生成的设备树。能区分请求值、实际值、约束及来源文件，保存冲突可恢复。 |
| 中 | west fallback 清单、分支新鲜度、多镜像、批量中断和清除模块后旧缓存仍可能让状态含糊。 | 明示范围、上次核对时间、目标域、逐项结果和参数归属，测试部分失败及重试。 |
| 中 | 原生活动栏联动中央编辑器和行内列表是特定交互取舍；需持续检查焦点、读屏、高对比和私有仓库。 | 可以只用键盘完成操作，取消后回原位。界面报告本次读到了什么；Git 凭据交由用户已配置的工具处理。 |

### 配套交付和验证边界

- **语言、平台与路径**。安装包内有中英文使用说明、命令名和部分界面翻译。模块页及其错误信息仍需补齐英文。配置中的示例路径、用户选择的运行时路径与可移植工程数据分别审。Windows 真机结果和 Linux 待验项分别记入专项表。
- **烧录、调试和测试**。支持能力由所选构建目录、镜像、运行器和调试配置共同决定。无硬件环境不能签收烧录或探针调试。Twister 测试计划和 sysbuild 域选择作为独立项审查。[Zephyr sysbuild](https://docs.zephyrproject.org/latest/build/sysbuild/index.html) · [Zephyr 测试工具](https://docs.zephyrproject.org/latest/develop/test/twister.html)
- **视觉与教学**。四页功能区在所有宽度逐块纵排。长路径和命令可换行，状态用文字和颜色共同表达。教程的实际操作截图使用 1920×1080，鼠标动作指明具体控件。当前版真机画面见[工作区](installed/workspace.png)、[构建](installed/build.png)、[工程配置](installed/configuration.png)、[模块](installed/modules.png)。
- **原型、实现与来源**。原型用示例数据，VSIX 读取本机工作区；原型的初始化按钮不能充当真实安装证据。工作台为独立工程。最初评审时，该目录没有 Git 元数据，因此无法确认与历史上游的分叉提交，对外发行条款也有待所有者确定。现公开仓库采用 [Apache-2.0](../../LICENSE)，第三方 YAML 组件使用其随附的[许可证](../vendor/js-yaml/LICENSE)。
- **变更同步**。每次变更先对应到功能编号；同步修改共享设计、原生宿主或视图、使用手册与该行的验收结果。保留旧版验收作为历史记录。带截图的安装验证与纯代码验证分别记录。

## 0.5.3 安装验收

[逐项操作、实测及安装版画面](local-selection.md) · 验收版本 0.5.3。VSIX 的 SHA-256 为 `92ebbc8d66c9f35f14975f0ca4b7f1eaaa9f2930cb94a44238cbe8820bee0015`。

## 0.5.2 历史安装验收

| 检查对象 | 本轮结果 |
| --- | --- |
| 正式 VSIX 与安装 | 在隔离的 Windows VS Code 中安装最终 VSIX 后测试，随后安装到当前用户的 VS Code。扩展列表返回 0.5.2。安装包 SHA-256 为 `6879e89add9b9c68371487887c2fe0c475df953e0cff25de3efefe6bca5e1da3`。 |
| 合并入口 | 中英文安装版均只有「工作区、构建、工程配置、模块」四项。无 west 的独立应用仍显示完整环境区。真实 west 工作区可定位清单和配置文件；模块页读取到实际条目。[west 工作区截图](installed/west-workspace.png) |
| 安装版布局 | 在编辑器实际宽度 1178、722、458、298 CSS 像素逐页检查，共 16 个状态，均无整页横向溢出。检查工作区环境与 west 分区、构建功能区、配置图与检查器的上下顺序。跳转至 west 后再切换构建会回到新页顶部。所有展示截图原始尺寸均为 1920×1080。 |
| 搜索与配置图 | 真机在超过 100 项的板列表中展开下一批，模糊搜索 `mps2an386` 并选中 `mps2/an386`。图从 100% 放大到 125% 的实际宽度与标示一致，可复位。[带指针的选板教学](../../extension/media/guide/board-picker.gif) |
| 原型与可读性 | 42 组原型视口和页面状态复查，以及长英文状态压力测试。首屏主机工具面板从 673 px 降至 413 px，三个主要环境变量均能在 1080p 首屏阅读。[原型布局实测与优化前后数据](prototype-layout.md) |
| 构建、配置与主题 | west 与 CMake 的真实 Zephyr 编译、生成器继承、目标切换和文件范围见[构建评审](environment-workspace-build.md)。配置片段回归见[工程配置评审](configuration-modules.md)。明暗主题文字对比度数据见[显示评审](workbench-debug.md)。 |

本次没有执行 Linux 真机、硬件探针调试或远端私有仓库端到端验收。文档中的人工勾选项保留待评状态。

## 维护双语文档

修改正文时，一起更新同目录的 `.md` 和 `.en.md`。逐项对照两种语言后运行 `python tests/test_bilingual_docs.py --record design/review/README.md`，将末尾路径替换为刚审核的中文页。运行 `python tests/test_bilingual_docs.py` 验证所有配对、链接和锚点。

**简体中文** | [English](README.en.md)
