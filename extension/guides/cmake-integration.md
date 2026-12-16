# 用 CMake 接入编译器和本地模块

**简体中文** | [English](cmake-integration.en.md)

这次做一个能在 QEMU 上运行的 Cortex-M4 应用。先让它打印 `Application only`，再加入一个本地库，让同一个应用打印 `Hello from the local module`。你可以在 Zephyr View 中操作，也可以用下面的命令在终端复现。

## 准备一份自己的工程

在命令面板运行 **Zephyr View: 复制入门示例…**，选择可写目录，然后在新窗口打开复制出的 `zephyr-view-examples` 文件夹。在其终端运行 `cd onboarding`。也可从源码复制整个 [onboarding 示例目录](../examples/onboarding)，从该目录开始操作。示例分为两部分。

- [app](../examples/onboarding/app) 是应用。`find_package(Zephyr REQUIRED HINTS $ENV{ZEPHYR_BASE})` 加载所选 Zephyr 源码提供的构建系统，`target_sources(app PRIVATE src/main.c)` 把入口文件交给应用目标。
- [modules/greeting](../examples/onboarding/modules/greeting) 是独立模块，内有 `zephyr/module.yml`、`Kconfig` 和 `CMakeLists.txt`。复制到别处后，选择它的新目录即可。

在「工作区 → 环境搭建」检查 CMake、Ninja、已安装 Zephyr 构建依赖的 Python、Zephyr 源码和适用于宿主机的 SDK。使用模拟器还需要 QEMU 的 ARM 系统模拟器。本例目标为 `mps2/an386`。使用 Zephyr 4.5.0-rc1 完全离线构建该目标时，还需要与这份 Zephyr 清单版本匹配的 `cmsis_6` 源码。其他目标和版本按各自清单准备依赖。[Zephyr 应用与工具要求](https://docs.zephyrproject.org/latest/develop/application/index.html) · [Zephyr SDK](https://docs.zephyrproject.org/latest/develop/toolchains/zephyr_sdk.html)

## 在工作台选目标、编译器与编译选项

1. 进入「构建」，选择 **CMake** 或 **west**，应用目录选 `app`，在开发板列表搜索并选中 `mps2/an386`。给本次配置一个新的构建目录，例如 `build/sdk-off`。
2. 查看「目标编译器」。SDK 已安装 ARM GNU 工具链时，这个目标的推荐编译器是 `arm-zephyr-eabi-gcc`。保留「自动」以沿用工程参数或 Zephyr 默认值，或选中所需的 SDK 编译器或外部 GNU 编译器，点击「应用」。换编译器时使用另一构建目录，例如 `build/external-on`。
3. 到「模块」，选择本地目录 `modules/greeting` 并勾选它。使用 west 构建时，已有清单模块会保留。选择 CMake 也一样，只要构建所用的 Python 已安装 west，且从 `ZEPHYR_BASE` 能找到对应的 west 工作区，Zephyr 仍会自动发现清单模块。完全离线时，如果既没有发现清单模块，工程也没有提供主模块列表，就要选全这块板需要的本地模块。本例还需勾选 `cmsis_6`。
4. 点击「配置」，查看构建记录中的 `CMAKE_C_COMPILER` 和板目标，再点击「构建」。默认只加载 `prj.conf`，此时得到打印 `Application only` 的第一个固件。并行任务数选「自动」即可，也可指定如 4，表示最多同时运行四个主机编译任务。
5. 打开「工程配置」的 Kconfig 分支，搜索 `ONBOARDING_GREETING`，启用并核对草稿，再保存到应用配置。也可以保持 `prj.conf` 原样，在构建的附加 CMake 参数中填写一行 `EXTRA_CONF_FILE=enable-greeting.conf`，使用样例随附的片段。重新「配置 → 构建」。开启后，启动固件会打印模块的问候语。

**选编译器并检查生成配置**

![在构建页选目标编译器并查看实际配置](media/toolchain-build.gif)

**将本地模块加入当前构建**

![选择本地模块并检查工程使用的模块](media/local-module.gif)

## 切换 GNU、LLVM 和 SDK 版本

- **查看工作区支持的方案。** 打开「工作区 → 环境搭建 → 源码与工具链」的 `ZEPHYR_TOOLCHAIN_VARIANT`。扩展从当前 Zephyr 源码或环境变量 `TOOLCHAIN_ROOT` 指定目录下的 `cmake/toolchain/<name>/generic.cmake` 读取方案。依源码版本，列表可能包含 `host/llvm`、`zephyr/llvm` 或外部工具链。要确认本机是否有匹配的编译器，选板后查看「构建 → 目标编译器」。 扩展可识别写在 `STREQUAL` 任一侧的编译器名称。例如，供应商的 `generic.cmake` 中写有 `if("llvm" STREQUAL TOOLCHAIN_VARIANT_COMPILER)` 时，支持这类选择的工作区会列出对应的 `/llvm` 选项。可以跨行书写比较条件，也可用括号组合多个条件。列表只收录明确写出的正向比较名称，跳过否定条件、示例字符串和动态名称。
- **指定工具链目录。** 选择 `armclang` 或 `iar` 后，在下方的 `ARMCLANG_TOOLCHAIN_PATH` 或 `IAR_TOOLCHAIN_PATH` 点**配置**选择目录，也可以点**输入路径…**。独立的 `host/llvm` 使用 `LLVM_TOOLCHAIN_PATH`，`zephyr/llvm` 使用 `ZEPHYR_SDK_INSTALL_DIR`。只有使用自定义工具链集成时才需要设置 `TOOLCHAIN_ROOT`，选择包含 `cmake/toolchain` 的根目录。这些设置仅对当前工作区文件夹生效。切换方案后，展开**其他方案的已保存目录**，点**恢复继承**可撤销旧目录设置。重新配置后在构建页核对实际使用的编译器。
- **核对配置输入。** 在**构建**页展开**目标编译器**，查看当前工具链所用的目录变量。点**配置工作区目录…**选择路径。如果工程用 `-D` 指定了这个目录，点**编辑参数**查看该定义。当目录与当前目标的上次配置不一致时，先核对两条路径。配置完成后，以 CMake 记录的编译器为准。
- **查找编译器。** 如果目标有超过 6 个候选，在**构建 → 目标编译器**点**查找编译器**。输入 `LLVM 1.0.1` 等关键词，按版本、名称和路径筛选。点一项先核对完整路径，再点**应用**。按 `Esc` 关闭列表会保留待应用的选择。
- **核对混合语言工程。** 在**目标编译器**中对照当前镜像的 C、C++ 和 ASM 编译器。共用同一路径的语言列在一起。若工程参数中的编译器绝对路径与已生成的构建目录冲突，点**核对 CMAKE_CXX_COMPILER** 等按钮，直接选中草稿里最后一次指定的值。确认需要更换编译器时，选择新构建目录再配置。
- **确认编译器家族。** 如果同一份 `CMakeCache.txt` 将 `ZEPHYR_TOOLCHAIN_VARIANT` 记为 `zephyr`，将 `TOOLCHAIN_VARIANT_COMPILER` 记为 `llvm`，环境和构建对照会显示 `zephyr/llvm`。若后一个值是 `gnu`，则显示 `zephyr/gnu`。多镜像构建只合并同一份缓存中的值。

  在附加 CMake 参数中分两行填写 `ZEPHYR_TOOLCHAIN_VARIANT=zephyr` 和 `TOOLCHAIN_VARIANT_COMPILER=llvm`，目标编译器和组件安装提示会按 `zephyr/llvm` 识别，原参数保持不变。指定了带编译器家族的完整值时，以完整值为准。

  若目标只显示 **LLVM · Clang**，先配置当前开发板，再看目标三元组。扩展按 SDK 的 `target.cmake` 中可识别的 `ARCH` 和 `CONFIG_*` 条件选择目标，支持括号分组。条件仍不确定时不会猜测三元组，请以实际构建命令为准。

  找不到已安装的 SDK 时，先核对当前 Zephyr 源码中 `FindHostTools.cmake` 的版本要求。例如 `find_package(Zephyr-sdk "1.0...<2.0")` 包含 1.0，排除 2.0。选择器也会检查字面版本的 `EXACT` 要求和 SDK 声明的最低兼容版本。如果 SDK 版本文件明确使用 `STREQUAL` 判断精确匹配，`1.0` 与 `1.0.0` 会按不同版本字符串处理。选择 SDK 父目录时，名称以 `Zephyr-sdk` 开头的子目录都会参与检查，大小写和版本后缀不限。选择器仍会核对包文件，匹配多个安装时可直接选择所需的 SDK 目录。若 SDK 同时包含两份版本脚本，选择器优先读取 `Zephyr-sdkConfig-version.cmake`，找不到时再读取 `Zephyr-sdkConfigVersion.cmake`。若版本由变量计算，请以 CMake 的配置结果为准。

  安装多个版本时，推荐项会核对当前 SDK 和编译器系列。从 GNU 切换到 LLVM 后，若当前 SDK 缺少对应工具，推荐项会留空。刷新会重新检查 SDK 搜索目录内的目录链接。同一套 SDK 只列一次。自动搜索会跳过失效链接和指向搜索目录以外的链接。

  查看 LLVM 候选时，扩展会检查 SDK 的 `target.cmake` 是否为当前架构设置编译目标。只设置编译参数的架构分支不会产生候选。若目标声明要求架构与某个 Kconfig 条件同时成立，请先生成该应用和开发板的配置，再刷新候选。

  如果当前 Zephyr 的 LLVM 分支直接要求载入 SDK 的 `cmake/zephyr/llvm/generic.cmake`，缺少这个文件时，目标编译器列表会跳过该 LLVM 候选。补齐 SDK 后刷新列表即可。可选引入和厂商自定义路径按各自的集成方式处理。

  对于 ARM 镜像，若配置时显式传入 `-DCMAKE_GDB:FILEPATH=绝对路径`，**自动调试**会使用指定的 GDB，包括带 Python 的版本。文件不可用时，请修正路径并重新配置。若未指定 GDB，使用 Zephyr SDK 的 LLVM 编译器构建时，构建只记录了通用 `gdb` 或没有找到 GDB，扩展会优先查找同一套 SDK 的 `arm-zephyr-eabi-gdb`。带工具链前缀的 GDB 和 `gdb-multiarch` 保留原有优先级。

  使用 IAR 或 ArmClang 构建 ARM 镜像时，先核对当前构建记录中的交叉 GDB。自动调试会跳过 ArmClang 隐式记录的 `mdb`。只有通用 `gdb` 或未找到调试器时，优先查找当前镜像所用 Zephyr SDK 中的 ARM GDB。需要指定其他兼容 GDB/MI 的调试器时，用 `-DCMAKE_GDB:FILEPATH` 设置绝对路径，再重新配置。

  对外部 ARM 工具链，自动调试会先检查镜像里明确指定的 GDB。缺少交叉调试器记录时，`gnuarmemb` 从 `GNUARMEMB_TOOLCHAIN_PATH/bin` 查找 `arm-none-eabi-gdb`，`cross-compile` 按绝对前缀 `CROSS_COMPILE` 查找。若只有前缀名，可在前缀匹配的 GCC 所在目录查找。切换工具链后，请先重新配置当前镜像。

  同时安装多版 Zephyr SDK 时，自动调试优先采用当前镜像记录的 `Zephyr-sdk_DIR`。如果缺少这项记录，且 SDK 安装路径为空或指向多版本的父目录，`zephyr` 和 `iar` 构建还能从本镜像的 `arm-zephyr-eabi-objcopy` 或 `arm-zephyr-eabi-gcc` 绝对路径推断 SDK 位置，供查找 GDB 和 QEMU 使用。

  自动调试也识别 `zephyr/gnu`、`zephyr/llvm` 和将 `llvm` 单独写入 `TOOLCHAIN_VARIANT_COMPILER` 的 Zephyr 构建。缺少 SDK 包路径时，LLVM 镜像可从 `llvm/bin` 下的 Clang 路径找回带 `sdk_version` 标记的 SDK。切换 SDK 后重新配置镜像，可避免继续沿用原来的工具记录。

  在 ARM QEMU 目标上，**自动调试**优先使用该镜像记录的模拟器。如果显式传入的 `-DQEMU` 路径不可用，请改正路径并重新配置。没有可用记录时，若设置了 `QEMU_BIN_PATH`，只在指定目录查找 `qemu-system-arm`。否则优先查找当前镜像所用 SDK 的主机工具，再检查系统搜索路径。

  对于在 `target.cmake` 末尾直接追加到 `TOOLCHAIN_C_FLAGS` 的 `--config` 参数，列表还会核对 SDK 的 `cmake/zephyr/llvm/` 下明确指定的配置文件，例如 `clang_compiler_rt.cfg`。缺文件时，补齐后重新检测。条件参数和自定义路径由 CMake 解析。

  如果当前映像的 `.config` 中有 `CONFIG_CPP=y`，扩展还会在该 SDK 编译器目录下查找同目标的 `g++` 或 `clang++`。缺少对应驱动时，该工具链不会出现在候选列表里。未启用 C++ 或仅选了开发板时，按 C 编译器检查。

  如果厂商在 `generic.cmake` 中用 `set()` 声明编译器列表，再用 `TOOLCHAIN_VARIANT_COMPILER IN_LIST` 判断，工具链选择器也会列出这些家族。可以用 `list(APPEND …)` 或 `list(PREPEND …)` 加入固定名称。动态值或条件修改过的列表需要由 CMake 在配置时确认。候选名称只说明工程声明了支持，实际编译器以配置结果为准。

  对于用 `ARCH IN_LIST` 选择目标的 SDK，扩展按每个判断位置的架构列表和当前构建的 Kconfig 条件解析目标。后面追加的架构只影响后续判断。若列表依赖动态变量，请先配置工程，再核对实际目标。

  工具链选择器也能识别 `MATCHES` 中首尾锚定的固定名称，例如 `^riscv$`，以及括号中的候选名称，例如 `^(llvm|gnu|armclang)$`。架构匹配也可与 Kconfig 条件组合。动态表达式和带通配符的规则仍需通过 CMake 配置确认。

  若同一架构下的芯片使用不同编译目标，选择器会核对当前镜像 `.config` 里的 `CONFIG_SOC`、`CONFIG_SOC_SERIES` 和 `CONFIG_SOC_FAMILY`。例如，`CONFIG_SOC_FAMILY MATCHES "microchip"` 检查家族名是否含有 `microchip`。缺少判断所需的配置时，请先配置当前应用，再核对编译目标。

  选择器也能识别 `CONFIG_SOC_SERIES IN_LIST series` 和 `CONFIG_BOARD_TARGET IN_LIST boards`。列表可以引用本文件前面已确定的列表。若列表依赖未知变量或条件修改，选择器会保留未确定状态。

  如果 SDK 用 `${ARCH}-${CONFIG_SOC_TOOLCHAIN_NAME}_zephyr-elf` 等模板拼接目标名，选择器会按当前镜像的架构和芯片配置解析。若所需字段缺失或包含路径分隔符，目标名会保持未确定，避免误选其他镜像的工具链。

  选择器会用当前镜像的板卡和芯片名称判断固定前缀或后缀。例如 `CONFIG_BOARD_TARGET MATCHES "/cpu0$"` 只匹配以 `/cpu0` 结尾的目标。若脚本改写了相关字段，选择器会将依赖原值的判断标为未确定。

  完整板卡目标也可以带修订号。例如 `CONFIG_BOARD_TARGET MATCHES "^kit@1[.]2[.]0/soc/cpu$"` 匹配 `kit@1.2.0/soc/cpu`。这里的 `[.]` 只匹配句点。若把句点写成通配符，选择器会保留未确定状态。

  对于 `kit@1.2.0/soc/cpu`，选择器可识别 `BOARD_QUALIFIERS` 的值 `soc/cpu`、`NORMALIZED_BOARD_QUALIFIERS` 的值 `soc_cpu` 和 `NORMALIZED_BOARD_TARGET` 的值 `kit_soc_cpu`。它会先核对同一镜像的板名、修订号和完整目标。信息缺失或矛盾时，相关判断保留为未确定。

  板卡和 SoC 条件还可以列出一组固定候选值。例如 `CONFIG_BOARD_TARGET MATCHES "(/cpu0|/cpu1)$"` 匹配以 `/cpu0` 或 `/cpu1` 结尾的目标。括号外的锚点对整组生效。带通配符或嵌套分组的条件仍需核对构建结果。

  如果 SDK 按板卡修订号选目标，选择器会读取当前镜像 `.config` 中的 `CONFIG_BOARD` 和 `CONFIG_BOARD_REVISION`。例如 `CONFIG_BOARD_REVISION STREQUAL "1.0"` 匹配指定修订，`STREQUAL ""` 匹配明确记录的空值。修订号缺失时，依赖其值的判断保持未确定。

  数字修订号按段比较。例如 `CONFIG_BOARD_REVISION VERSION_LESS "1.10"` 在修订号为 `1.2` 时成立，`VERSION_EQUAL "1.2.0"` 也成立。支持一至四段，每段最多九位数字。空值、字母修订号和动态表达式的版本比较保持未确定。

  如果 SDK 的目标条件或名称模板使用 `SOC_NAME`、`SOC_SERIES`、`SOC_FAMILY` 或 `SOC_TOOLCHAIN_NAME`，选择器会按当前镜像的 `CONFIG_SOC`、`CONFIG_SOC_SERIES`、`CONFIG_SOC_FAMILY` 或 `CONFIG_SOC_TOOLCHAIN_NAME` 解析。缺少所需值或脚本重新赋值且无法确认时，目标保持未确定。

  GNU 和 LLVM 目标规则都可以用当前镜像的 `CONFIG_ARCH` 做精确判断，例如 `CONFIG_ARCH STREQUAL arm`、`CONFIG_ARCH IN_LIST cores` 或 `CONFIG_ARCH MATCHES "^(arm|xtensa)$"`。若还没有该镜像的配置，选择器会保留未确定状态。仅有板卡架构信息时，不会替代缺失的配置值。

  如果 SDK 脚本先通过 `list(REMOVE_ITEM)` 从已知列表删除编译器，再用 `IN_LIST` 判断目标，选择器会使用删减后的列表。删减项无法静态确定时，受影响的条件保留为未确定。

  对于 `list(FILTER)` 的 `INCLUDE` 和 `EXCLUDE`，选择器能识别完整名称匹配，例如 `^(gnu|llvm)$`。如果筛选条件取决于运行时变量、条件分支或更复杂的正则表达式，选择器会把受影响的判断保留为未确定。

  如果 SDK 先用 `set(drivers "")` 清空编译器列表，再用 `list(APPEND)` 或 `list(PREPEND)` 填入名称，选择器按新列表判断。仅用 `unset(drivers)` 时，外层或缓存中可能还有同名变量，选择器会保留未确定状态。
- **仅为当前应用和板使用 Clang。** 若只有 LLVM 适用，看到「采用 LLVM / Clang」可直接点击。GNU 和 LLVM 都可用时，选中 LLVM 并点「应用」。保留「自动」时，推荐项不会覆盖工程选择。配置后，若能从 SDK 规则和当前构建的 `.config` 确认目标，编译器列表会显示类似 `LLVM · Clang · armv7m-none-eabi` 的名称。条件不明时只显示 `LLVM · Clang`。列表优先采用 SDK 在 `CMAKE_C_COMPILER_TARGET` 中明确设置的 C 目标，包括通过 `triple` 传入的目标。若 SDK 用 `if(triple)` 判断是否设置目标，空字符串不满足条件，但仍满足 `if(DEFINED triple)`。如果 SDK 脚本中对 `CMAKE_C_COMPILER_TARGET` 的赋值都被当前配置明确禁用或只会清空目标，单独定义 `triple` 也不会让 LLVM 出现在候选列表中。工具链选择会读取目标脚本里明确的局部布尔赋值。例如 `set(CONFIG_64BIT OFF)` 会关闭 64 位分支，但 `if(DEFINED CONFIG_64BIT)` 仍成立。如果目标脚本使用 `CONFIG_64BIT STREQUAL "y"`，工具链选择会逐字比较字符串。`ON`、`1` 和大写 `Y` 都不匹配小写 `y`。这项判断不会改写构建缓存。如果 SDK 用 `string(APPEND)` 或 `string(PREPEND)` 分段拼接 GNU 或 LLVM 的目标名，扩展会按顺序组合可确定的片段。遇到无法解析的片段时，不会把半截名称当作目标。如果脚本用 `string(CONCAT)` 重写目标，扩展会重新计算完整目标名，无法确定时也不会沿用旧值。识别工具链目标时也会跟踪 `string(TOLOWER)` 和 `string(TOUPPER)` 的大小写转换，包括写回原变量的情况。如果 SDK 用 `OR` 并列多个架构名，扩展会逐一识别，再根据当前构建的配置判断架构分支内的 `AND` 和 `OR` 条件。
- **并存多个版本。** 将工作区的 `ZEPHYR_SDK_INSTALL_DIR` 指向多个 `zephyr-sdk-*` 子目录的共同父目录。按子目录名区分同名编译器，选中一项并应用，构建命令会带入具体 SDK 目录和工具链。若工程已用 `-DZEPHYR_SDK_INSTALL_DIR` 指定目录，优先使用工程指定的位置。同一绝对路径改写为带末尾分隔符或 `.` 的形式，仍会保留已选版本。Windows 盘符大小写和斜杠方向也不影响选择。新增第二套 SDK 后，如果原编译器仍在原路径，**目标编译器**会预选该项并标为**待应用**。核对路径后点**应用**固定目录。若原编译器缺失，请从列表重新选择。
- **切换后验证。** 要恢复原工程参数，选「自动」并应用。切换工具链或 SDK 后，使用新构建目录，或确认当前应用与目标后点「清除配置」。重新配置，核对 `CMakeCache.txt` 中的 `CMAKE_C_COMPILER` 和 `compile_commands.json` 中当前源文件的命令。

## 哪个文件决定了结果？

| 输入 | Zephyr / CMake 如何使用 | 如何确认 |
| --- | --- | --- |
| `BOARD=mps2/an386` 与工具链变体 | 板和 SoC 提供 Cortex-M4 架构信息；工具链变体负责查找编译器、链接器和配套工具 | 在构建目录打开 `CMakeCache.txt`，搜索 `CMAKE_C_COMPILER`；在 `compile_commands.json` 找到 `main.c` 的 `-mcpu=cortex-m4` |
| [zephyr/module.yml](../examples/onboarding/modules/greeting/zephyr/module.yml) | `name` 标识模块，`build.cmake: .` 指向模块根目录，`build.kconfig: Kconfig` 注册定义文件。两个路径均相对于模块根 | 在构建目录的 `zephyr_modules.txt` 搜索 `onboarding_greeting` 和目录 |
| [Kconfig](../examples/onboarding/modules/greeting/Kconfig) 与 [enable-greeting.conf](../examples/onboarding/app/enable-greeting.conf) | 定义一个默认为关闭的布尔符号；应用片段将 `CONFIG_ONBOARDING_GREETING` 设为 `y` | 在 `zephyr/.config` 找 `CONFIG_ONBOARDING_GREETING=y` 或 `# CONFIG_ONBOARDING_GREETING is not set` |
| [模块 CMakeLists.txt](../examples/onboarding/modules/greeting/CMakeLists.txt) 与 [应用入口](../examples/onboarding/app/src/main.c) | 符号为真时导出公共头文件目录、建立 Zephyr 库并编译 `src/greeting.c`；应用使用同一符号调用库函数 | 只有开启时，`compile_commands.json` 才列出 `greeting.c`，生成的 `zephyr/zephyr.elf` 打印模块消息 |

迁移自己的库时，先用 `module.yml` 告诉 Zephyr 库的 CMake 和 Kconfig 在哪里，再把实际源文件交给 `zephyr_library_sources()`。在 `.conf` 中使用 `CONFIG_` 前缀，在定义符号的 `Kconfig` 中使用不带前缀的名字。要给库加专用编译选项，可在 `zephyr_library()` 后用 `zephyr_library_compile_options(...)`，这样选项只作用于这个库。[模块接入规范](https://docs.zephyrproject.org/latest/develop/modules.html) · [Kconfig 配置合并规则](https://docs.zephyrproject.org/latest/build/kconfig/setting.html)

## 用命令复现

先激活 Zephyr 的 Python 环境，让当前终端能找到 CMake 和 Ninja。`ZEPHYR_BASE` 指向含有 `VERSION` 和 `share/zephyr-package` 的 Zephyr 源码根。未注册的 SDK 可通过环境变量 `ZEPHYR_SDK_INSTALL_DIR` 指向 SDK 根目录。工作台中为任务设置的环境值若没有在终端生效，在终端单独设置。下列变量先从示例副本取得绝对路径，以便切换目录后仍然有效。

**PowerShell**

```powershell
$lab = (Get-Location).Path
$greeting = (Resolve-Path ./modules/greeting).Path.Replace('\', '/')
```

**Bash / zsh**

```sh
lab="$PWD"
greeting="$lab/modules/greeting"
```

**路线 A · 已有 west 工作区。** 在同一终端切换到已初始化的 west 工作区，再运行：

```sh
west build -b mps2/an386 -d "$lab/build/west-on" "$lab/app" -- "-DEXTRA_ZEPHYR_MODULES=$greeting" -DEXTRA_CONF_FILE=enable-greeting.conf
```

`--` 之前是 west 的参数，之后传给 CMake。`EXTRA_ZEPHYR_MODULES` 把本地模块追加到清单发现的模块上。构建后可以执行 `west build -d "$lab/build/west-on" -t run` 启动 QEMU，再用 `Ctrl+A`、`X` 退出。[west 构建选项](https://docs.zephyrproject.org/latest/develop/west/build-flash-debug.html)

**路线 B · 独立 CMake，使用 SDK。** 切回示例副本。获取本机 `cmsis_6` **模块根目录**，里面应有 `zephyr/module.yml`；填写真实路径，可从资源管理器复制。完全离线时，`ZEPHYR_MODULES` 需要包含所选板和应用的全部所需模块。

```powershell
$cmsis = (Resolve-Path (Read-Host 'cmsis_6')).Path.Replace('\', '/')
```

```sh
# Bash / zsh
printf 'cmsis_6: '; IFS= read -r cmsis
```

下列命令适用于两种终端。引号让分号分隔的两个路径作为一个 CMake 参数传入：

```sh
cmake -S app -B build/sdk-off -G Ninja -DBOARD=mps2/an386 -DZEPHYR_TOOLCHAIN_VARIANT=zephyr "-DZEPHYR_MODULES=$cmsis;$greeting"
cmake --build build/sdk-off --parallel 4
cmake --build build/sdk-off --target run
```

先观察 `Application only`。退出模拟器后，开启功能并重复构建：

```sh
cmake -S app -B build/sdk-off -DEXTRA_CONF_FILE=enable-greeting.conf
cmake --build build/sdk-off --parallel 4
cmake --build build/sdk-off --target run
```

恢复关闭可运行 `cmake -S app -B build/sdk-off -DEXTRA_CONF_FILE=` 后再次构建。要复现首次配置，用一个新的构建目录。[不使用 west 提供模块](https://docs.zephyrproject.org/latest/develop/modules.html#without-west)

**选择调试优化。** 示例的 [debug.conf](../examples/onboarding/app/debug.conf) 启用了 `CONFIG_DEBUG_OPTIMIZATIONS`。要同时使用模块与调试优化，在构建页「附加 CMake 参数」填 `EXTRA_CONF_FILE=enable-greeting.conf;debug.conf`；或在路线 B 成功后运行下面两行。在 `compile_commands.json` 找到 `greeting.c` 的编译命令，本例 GNU 工具链生成了 `-Og`。构建任务数控制并发，优化选项控制生成的机器码。

```sh
cmake -S app -B build/sdk-off "-DEXTRA_CONF_FILE=enable-greeting.conf;debug.conf"
cmake --build build/sdk-off --parallel 4
```

**路线 C · 给 CMake 换外部 GNU 交叉编译器。** 安装与宿主机匹配、支持 Cortex-M4 的 Arm GNU 裸机工具链，在当前终端确认 `arm-none-eabi-gcc --version` 可用。以下命令从真实可执行文件取得带结尾连字符的工具前缀：

```powershell
$gcc = (Get-Command arm-none-eabi-gcc).Source
$prefix = ($gcc -replace 'gcc(\.exe)?$', '').Replace('\', '/')
```

```sh
# Bash / zsh
gcc_path=$(command -v arm-none-eabi-gcc)
prefix=${gcc_path%gcc}
```

```sh
cmake -S app -B build/external-on -G Ninja -DBOARD=mps2/an386 -DZEPHYR_TOOLCHAIN_VARIANT=cross-compile "-DCROSS_COMPILE=$prefix" "-DZEPHYR_MODULES=$cmsis;$greeting" -DEXTRA_CONF_FILE=enable-greeting.conf
cmake --build build/external-on --parallel 4
```

`CROSS_COMPILE` 形如 `…/bin/arm-none-eabi-`。Zephyr 用这个前缀找到 gcc、ld 和 objcopy 等工具，`CMAKE_C_COMPILER` 记录最终选用的可执行文件。只有 gcc 而缺少工具链的其他部分，可能在链接或生成镜像时失败。[Zephyr 外部交叉编译器接口](https://docs.zephyrproject.org/latest/develop/toolchains/other_x_compilers.html)

若不同板卡共用一个工作区，可按板设置前缀。例如，目标 `mps2/an386` 对应 `CROSS_COMPILE_mps2_an386`。推荐编译器时，先查当前构建的 CMake 缓存（含本次 `-D` 更新），再查环境变量。每一层都先查板级变量，再查通用的 `CROSS_COMPILE`。若板级前缀明确设为空，扩展不会据此推荐其他工具链。

当前镜像启用 `CONFIG_CPP=y` 时，自动推荐的外部 `CROSS_COMPILE` 工具链必须在同一目录下有同前缀的 `gcc` 和 `g++`。纯 C 镜像只检查 `gcc`。仍可手动指定编译器。

在 Windows 上，同一编译器目录在 `PATH` 和 `CROSS_COMPILE` 中的大小写可以不同。自动推荐只列一次，手动填写的路径保留原有拼写。手动输入以短横线结尾的前缀时，`PATH` 中包含空格的目录和完整的 `CROSS_COMPILE` 前缀都可以用一对双引号包住。

## 已验证的结果与排查

**Windows 上的 LLVM 链接失败。** 实测 Zephyr SDK 1.0.1 的 LLVM 19.1.7 在调用 `ld.lld.exe` 时可能报 `command failed due to signal`、堆损坏或 `0xC0000374`。遇到这些症状，可换一个全新的构建目录，在「附加 CMake 参数」填入 `CMAKE_EXE_LINKER_FLAGS_INIT=-Wl,--threads=1`，重新配置并构建。若已有这项设置或显式指定了 `CMAKE_EXE_LINKER_FLAGS`，在对应原值后加一个空格和 `-Wl,--threads=1`，保留原参数。`_INIT` 只在创建缓存时生效。此选项只限制链接器线程数，扩展不会自动添加。

在 Windows 11、Zephyr 4.5.0-rc1、`mps2/an386` 上，以下三个构建都生成了 ELF，并在 QEMU 的串口看到了预期消息。两条独立 CMake 路线使用没有安装 west 的 Python 环境。

| 构建方式 | CMake 记录的编译器 | `greeting.c` 编译单元 | QEMU 启动输出 |
| --- | --- | --- | --- |
| west + Zephyr SDK 1.0.1，开启 | `arm-zephyr-eabi-gcc` | 1 | `Hello from the local module` |
| CMake + Zephyr SDK 1.0.1，关闭 | `arm-zephyr-eabi-gcc` | 0 | `Application only` |
| CMake + 外部 Arm GNU 10.3.1，开启 | `arm-none-eabi-gcc` | 1 | `Hello from the local module` |

若出现未定义的 Kconfig 符号，先在 `zephyr_modules.txt` 找模块，再检查 `module.yml` 的 Kconfig 路径。若配置成功但功能没打开，检查 `.config` 的实际值和合并片段的顺序。若 Windows 上的上述 Zephyr 版本报 `-imacros` 或含空格的路径被拆为多个输入文件，可在路径无空格的新构建目录重试；本次使用同一套源码在新目录完成了构建。

要把同一个应用移植到自己的板卡，见[新增开发板与 SoC](hardware-port.md)。

**简体中文** | [English](cmake-integration.en.md)
