# Zephyr View

**简体中文** | [English](README.en.md)

在 VS Code 活动栏点 **Zephyr View**。已有构建目标时，直接点侧栏的**编程工作室**。首次配置应用时，先点**打开构建页**。在**函数调用图**查看调用方与被调函数，在**并发分析**选择队列、信号量或互斥锁。点击调用点的行号可在右侧原生编辑器查看源码。要编写新的可视化程序，选择**新建程序设计…**。

调试暂停时，打开工具栏的**调用栈**，选择线程和栈帧，查看这次执行停在哪一行。**UML 类图**可查看按值成员、指针关联、继承和头文件声明，也可导出 PlantUML。**UML 建模…**提供 14 种模板，并可选择 UMLet 画布拖放图元。 [工作室操作指南与 1080p 演示](extension/guides/visual-program.md)

在 VS Code 中配置、构建和调试 Zephyr 应用。支持 west 工作区和独立 CMake 工程，可使用已有源码、模块、SDK 与离线安装包。

[下载当前预发布版 VSIX](https://github.com/FormingSystem/Zephyr-View/releases) · [使用手册](extension/README.md) · [Apache-2.0](LICENSE) · [第三方声明](extension/ThirdPartyNotices.txt)

在发布页展开 **Assets**，按运行插件的系统选择 **Windows**、**Linux** 或 **macOS**，下载对应的 `Zephyr-View-平台-版本号.vsix`。在 VS Code 的「扩展 → … → 从 VSIX 安装…」中选择它。三个安装包共用同一个扩展 ID，升级时无需卸载旧版。

**更新已有安装**　按 `F1`，运行 **Zephyr View: 检查 GitHub 更新**。旧版没有这条命令时，先按上面的方法手动升级一次。以后可以在通知中核对版本和平台，选择**下载并安装**，再确认**重新加载窗口**。[检查频率与更新失败处理](extension/GETTING_STARTED.md#更新-zephyr-view)

首次使用可从[入门指南](extension/GETTING_STARTED.md)开始。随包提供操作动图、可编译的应用和本地模块，以及一套树外板与 SoC 示例。

**搭建环境**　打开「工作区 → 环境搭建」。新电脑可点**一键搭建…**核对推荐项，已有工具可点**自定义补齐…**。需要带到离线电脑使用时，点工具行的**下载…**保存校验过的文件。[查看平台、下载版本和 SDK 工具选择](extension/GETTING_STARTED.md#搭建构建环境)

在 VS Code 活动栏打开 **Zephyr View**。侧栏显示当前工程与目标，保留正在编辑的文件。点**打开构建页**可探测构建环境。编辑代码时，左栏保留配置、构建和调试操作。在工作区查看构建进程使用的环境变量；在构建页核对配置输入和 CMake 上次记录的值。工作台支持 west 和 CMake。选板后可以在同一行组查看识别到的 DTS。在「工程配置」展开当前应用的配置图，双击软件符号或实际硬件节点，在节点旁修改。支持空白处拖动、Ctrl + 滚轮缩放、另存副本和写回应用配置。

在「工作区 → 环境搭建 → 探针与驱动」逐项查看本机工具路径和已连接的设备，选择已有工具目录，或从该行部署工具与驱动。

在「构建」选好开发板和 CPU 后，可以直接使用推荐的 SDK 编译器，也可为当前应用和板选用其他本机工具链。配置完成后可在同一处核对 `CMAKE_C_COMPILER`。

- [配置图实机演示 · 1920×1080](extension/media/guide/configuration-map.gif)
- [跨架构构建验收与复现步骤](design/review/adaptive-builds.md) · [0.5.15 构建页实机截图](design/review/installed/adaptive-board-0.5.15.png)
- [设计及逐项评审](design/review/README.md)
- [打开交互设计稿](design/index.html#workspace)
- [Zephyr 标准适配清单](design/review/standard-adaptation.md) · [全库识别结果](design/review/catalog-coverage.md) · [原生构建对照](design/review/adaptive-builds.md)
- [跨平台安装与验证记录](design/review/platform-support.md)
- [组件安装、固件烧写和工作台全量评审](design/review/installation-and-flashing.md)
- [逐模块评审和验收条件](design/review/module-refinement.md)

在「编程工作室 → 并发分析 → 打开完整并发报告」可以生成消息队列、信号量或互斥量的双线程工程，分析当前应用的调用关系，也可以在断点处核对栈帧与变量。示例工程可用 west 或 CMake 构建。[线程入门](extension/guides/threads.md) · [详细设计与验证](design/review/thread-studio.md) · [离线交互稿](design/review/thread-studio-preview.html)

## 商业使用与许可

Zephyr View 与 Zephyr RTOS 的项目主许可证均为 Apache-2.0。你可以在商业产品中使用、修改和分发本项目的原创代码、文档和设计资源。再分发时须随附许可证，保留适用的版权和归属声明，并在修改过的文件中注明改动。随包分发的第三方组件按各自的许可证使用。[许可全文](LICENSE) · [第三方声明](extension/ThirdPartyNotices.txt)

## 品牌标识

<img src="design/marketplace-icon.png" alt="Zephyr View 产品标识" width="64" height="64">

青绿色底上的白色翼形与两个节点是 Zephyr View 的品牌标识。VS Code 活动栏使用同一轮廓，颜色随主题切换。 [下载 2048 × 2048 PNG](design/marketplace-icon.png) · [下载彩色矢量原稿](design/zephyr-view-logo.svg)

**简体中文** | [English](README.en.md)
