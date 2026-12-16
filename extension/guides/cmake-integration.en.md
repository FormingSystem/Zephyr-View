# Connect a compiler and a local module to a Zephyr CMake application

[简体中文](cmake-integration.md) | **English**

Build a Cortex-M4 application that runs in QEMU. First it prints `Application only`. Then you enable a local library and the same application prints `Hello from the local module`. Start in Zephyr View, or reproduce the steps with the terminal commands below.

## Make a working copy

Run **Zephyr View: Copy Tutorial Examples…** from the Command Palette. Choose a writable destination and open the new `zephyr-view-examples` folder. Run `cd onboarding` in its terminal. You can also copy the whole [onboarding example](../examples/onboarding) from the repository and start your terminal there. The example has two parts:

- [app](../examples/onboarding/app) is the application. Its `find_package(Zephyr REQUIRED HINTS $ENV{ZEPHYR_BASE})` loads the build system from your chosen Zephyr source tree. `target_sources(app PRIVATE src/main.c)` adds the entry point to the application target.
- [modules/greeting](../examples/onboarding/modules/greeting) is a separate module. It contains `zephyr/module.yml`, `Kconfig` and `CMakeLists.txt`. If you move it, select its new directory.

Under **Workspace → Environment setup**, check CMake, Ninja, a Python installation with Zephyr's build dependencies, the Zephyr source tree and an SDK for your host. To run the firmware, install the QEMU ARM system emulator. The target for this lab is `mps2/an386`. Building it fully offline with Zephyr 4.5.0-rc1 also requires the `cmsis_6` source at the revision in that Zephyr checkout's manifest. Other boards and Zephyr versions can require different modules. [Zephyr application development](https://docs.zephyrproject.org/latest/develop/application/index.html) · [Zephyr SDK](https://docs.zephyrproject.org/latest/develop/toolchains/zephyr_sdk.html)

## Choose a target, a compiler and a build option in the workbench

1. Open **Build**, choose **CMake** or **west**, and select `app` as the application directory. In the board picker, search for and select `mps2/an386`. Choose a fresh build directory, for example `build/sdk-off`.
2. Find **Target compiler**. With the SDK’s GNU toolchain for ARM installed, the recommended compiler for this board is `arm-zephyr-eabi-gcc`. Keep **Automatic** to follow project settings or Zephyr defaults. To override the choice, select an SDK compiler or an external GNU compiler and choose **Apply**. When changing compilers, select a different build directory such as `build/external-on`.
3. Under **Modules**, select the local `modules/greeting` directory and check it. A west build keeps the existing manifest modules. A CMake build can discover those same modules when its Python has west installed and can find the west workspace from `ZEPHYR_BASE`. For a fully offline build that discovers no manifest modules and has no primary module list supplied by the project, select the complete set of local dependencies for your board. For this example, also check `cmsis_6`.
4. Choose **Configure**. Check the recorded `CMAKE_C_COMPILER` and board target, then choose **Build**. By default only `prj.conf` supplies the application settings. This first firmware prints `Application only`. Parallel jobs can stay on **Auto**. Selecting 4 allows up to four compiler jobs on the host.
5. In **Project Configuration**, open the Kconfig branch, search for `ONBOARDING_GREETING`, enable it, review the draft and save to the application configuration. To try the same change while preserving `prj.conf`, enter `EXTRA_CONF_FILE=enable-greeting.conf` on its own line under **Additional CMake definitions** on the Build page. This applies the supplied fragment. Configure and build again. The firmware now prints the module’s greeting.

**Choose a compiler and check the recorded build configuration**

![Choosing the target compiler and inspecting the actual build configuration](media/toolchain-build.gif)

**Include a local module in the current build**

![Selecting a local module and checking which modules the project uses](media/local-module.gif)

## Switch between GNU, LLVM and SDK versions

- **Check workspace support.** Open `ZEPHYR_TOOLCHAIN_VARIANT` under **Workspace → Environment setup → Source and toolchain**. The extension reads `cmake/toolchain/<name>/generic.cmake` in the current Zephyr checkout or the directory specified by the `TOOLCHAIN_ROOT` environment variable. Depending on the checkout, the list may include `host/llvm`, `zephyr/llvm` or external toolchains. To check for a matching local compiler, select a board and look under **Build → Target compiler**. The extension recognizes compiler names on either side of `STREQUAL`. For example, if the vendor’s `generic.cmake` contains `if("llvm" STREQUAL TOOLCHAIN_VARIANT_COMPILER)`, a workspace that supports compiler selection lists the corresponding `/llvm` option. Comparisons can span lines or use grouped conditions. The list includes literal names from positive comparisons and skips negated conditions, example strings and dynamic names.
- **Choose a toolchain directory.** Select `armclang` or `iar`. Under `ARMCLANG_TOOLCHAIN_PATH` or `IAR_TOOLCHAIN_PATH`, use **Configure** to browse or **Enter path…** to type the directory. Standalone `host/llvm` uses `LLVM_TOOLCHAIN_PATH`. The `zephyr/llvm` variant uses `ZEPHYR_SDK_INSTALL_DIR`. For a custom integration, set `TOOLCHAIN_ROOT` to the root containing `cmake/toolchain`. Settings apply to this workspace folder only. After switching variants, open **Other saved toolchain paths** and choose **Inherit** to remove a previous override. Configure again and check the actual compiler on the Build page.
- **Check the configuration input.** Expand **Target compiler** on the **Build** page to see the directory variable for the active toolchain. Choose **Configure workspace directory…** to browse. If the project supplies the directory with `-D`, choose **Edit definitions** to review that argument. If the directory differs from the last configuration for this target, compare both paths. After configuring, check which compiler CMake recorded.
- **Find a compiler.** When a target has more than 6 candidates, choose **Find compiler** under **Build → Target compiler**. Enter terms such as `LLVM 1.0.1` to filter by version, name and path. Select a result to review its full path, then choose **Apply**. Pressing `Esc` closes the list and keeps the pending selection.
- **Check mixed-language projects.** In **Target compiler**, compare the C, C++ and ASM drivers for the current image. Languages sharing a path appear together. If an absolute compiler path in the project arguments conflicts with the generated build, click the corresponding action, such as **Review CMAKE_CXX_COMPILER**, to select the last value in the draft. To switch compilers, choose a fresh build directory and configure again.
- **Check the compiler family.** When `CMakeCache.txt` records `zephyr` under `ZEPHYR_TOOLCHAIN_VARIANT` and `llvm` under `TOOLCHAIN_VARIANT_COMPILER`, the workspace and build comparisons show `zephyr/llvm`. A family of `gnu` gives `zephyr/gnu`. For multi-image builds, both values must come from the same cache file.

  Enter `ZEPHYR_TOOLCHAIN_VARIANT=zephyr` and `TOOLCHAIN_VARIANT_COMPILER=llvm` on separate lines under **Additional CMake definitions**. The compiler picker and component setup recognize `zephyr/llvm` and leave both arguments intact. A variant that already includes a compiler family takes precedence.

  If the label shows only **LLVM · Clang**, configure the board and check the target triple again. The picker evaluates supported `ARCH` and `CONFIG_*` tests in the SDK’s `target.cmake`, including grouped conditions. If the result remains uncertain, it omits the triple. Check the actual build command for confirmation.

  If an installed SDK is missing, check the version requested in your checkout’s `FindHostTools.cmake`. For example, `find_package(Zephyr-sdk "1.0...<2.0")` includes 1.0 and excludes 2.0. The picker also checks literal `EXACT` requests and the minimum compatible version declared by the SDK. If the SDK version file explicitly uses `STREQUAL` for an exact match, the picker distinguishes `1.0` from `1.0.0`. When you select a parent folder, the picker checks subfolders starting with `Zephyr-sdk` regardless of case or version suffix. It verifies the package files. If several installations match, select the SDK directory you need. The picker reads `Zephyr-sdkConfig-version.cmake` first and falls back to `Zephyr-sdkConfigVersion.cmake` if the first file is absent. For versions computed from variables, check the CMake configuration result.

  With several versions installed, recommendations match both the current SDK and the selected compiler family. If you switch from GNU to LLVM and this SDK lacks the matching tools, the recommendation stays empty. Refresh rechecks directory links under the SDK search root. Each installation appears once. Automatic discovery skips broken links and links outside the search root.

  For LLVM, the picker checks whether the SDK’s `target.cmake` sets a compiler target for the selected architecture. A branch that sets only compiler flags does not qualify. If the declaration requires both the architecture and a Kconfig condition, configure the application for this board and refresh the list.

  When the LLVM branch of the current Zephyr checkout directly requires `cmake/zephyr/llvm/generic.cmake` from the SDK, the target compiler picker skips LLVM candidates missing that file. Restore the SDK file and refresh the list. Optional includes and custom vendor paths keep their own integration rules.

  For ARM images, **Auto debug** uses the exact debugger you supply with `-DCMAKE_GDB:FILEPATH=absolute-path`, including a Python-enabled GDB. If the executable is unavailable, correct the path and reconfigure. Without an explicit selection, an LLVM build using the Zephyr SDK may record a generic `gdb` or no GDB. In that case the extension looks for `arm-zephyr-eabi-gdb` in the same SDK first. Prefixed cross debuggers and `gdb-multiarch` keep their existing priority.

  For ARM images built with IAR or ArmClang, check the cross debugger recorded in the current build. Auto debug skips an implicit ArmClang `mdb` entry. When only a generic `gdb` is recorded or no debugger is found, it first looks for ARM GDB in the Zephyr SDK used by the image. To select another GDB/MI-compatible debugger, set `-DCMAKE_GDB:FILEPATH` to its absolute path and reconfigure.

  With external ARM toolchains, Auto debug checks the GDB specified for the image first. If no cross debugger is recorded, `gnuarmemb` looks for `arm-none-eabi-gdb` under `GNUARMEMB_TOOLCHAIN_PATH/bin`. For `cross-compile`, it uses the absolute `CROSS_COMPILE` prefix. With a bare prefix it can check the directory of a matching GCC executable. Reconfigure the selected image after switching toolchains.

  With multiple Zephyr SDK versions installed, Auto debug prefers the selected image’s `Zephyr-sdk_DIR`. If this entry is missing and the installation path is empty or points to a parent directory, `zephyr` and `iar` builds can use the absolute path of the image’s `arm-zephyr-eabi-objcopy` or `arm-zephyr-eabi-gcc` to locate the SDK for GDB and QEMU.

  Auto debug also recognizes `zephyr/gnu`, `zephyr/llvm` and Zephyr builds that record `llvm` separately in `TOOLCHAIN_VARIANT_COMPILER`. If the SDK package path is missing, the Clang path under `llvm/bin` can identify a Zephyr SDK with an `sdk_version` marker. Reconfigure the image after changing SDKs to refresh its tool paths.

  For ARM QEMU targets, **Auto debug** uses the emulator recorded for the image first. If an explicit `-DQEMU` path fails, correct it and reconfigure. Without a usable record or an explicit path, setting `QEMU_BIN_PATH` limits the search for `qemu-system-arm` to the specified directories. Otherwise the search starts in the host tools of the SDK used for this image, then checks the system path.

  The picker also checks literal `--config` files under the SDK’s `cmake/zephyr/llvm/` directory, such as `clang_compiler_rt.cfg`, when `target.cmake` appends them directly to `TOOLCHAIN_C_FLAGS` at the end. Restore missing files and refresh the list. CMake resolves conditional flags and custom paths.

  With `CONFIG_CPP=y` in the current image’s `.config`, the picker also checks for the matching `g++` or `clang++` in the same SDK compiler directory. Toolchains missing that driver are omitted. If C++ is disabled or only the board is known, the picker checks the C compiler.

  The toolchain picker also reads literal compiler lists declared with `set()` in a vendor’s `generic.cmake` and tested with `TOOLCHAIN_VARIANT_COMPILER IN_LIST`. It recognizes fixed names added with `list(APPEND …)` or `list(PREPEND …)`. CMake resolves dynamic values and conditional edits at configure time. The list describes supported families. Check the configure result for the compiler actually used.

  For SDKs that select a target using `ARCH IN_LIST`, the extension checks the architecture list at each condition along with the current build’s Kconfig flags. Appending an architecture affects only later checks. If the list depends on dynamic variables, configure the project and verify the resulting target.

  The picker also recognizes fixed names anchored at both ends in `MATCHES`, such as `^riscv$`, and grouped alternatives such as `^(llvm|gnu|armclang)$`. Architecture checks can be combined with Kconfig conditions. Configure with CMake to resolve dynamic expressions and wildcard patterns.

  If chips with the same architecture use different compiler targets, the picker checks `CONFIG_SOC`, `CONFIG_SOC_SERIES` and `CONFIG_SOC_FAMILY` in the current image’s `.config`. For example, `CONFIG_SOC_FAMILY MATCHES "microchip"` checks whether the family name contains `microchip`. If a required value is missing, configure the current application and check the target again.

  The picker also recognizes `CONFIG_SOC_SERIES IN_LIST series` and `CONFIG_BOARD_TARGET IN_LIST boards`. Lists can include other lists already defined in the same file. A list that depends on an unknown variable or conditional edit remains unresolved.

  For SDK target templates such as `${ARCH}-${CONFIG_SOC_TOOLCHAIN_NAME}_zephyr-elf`, the picker uses the architecture and SoC settings of the current image. Missing fields or path separators leave the target unresolved to avoid selecting another image’s toolchain.

  The picker checks literal prefixes and suffixes against the current image’s board and SoC names. For example, `CONFIG_BOARD_TARGET MATCHES "/cpu0$"` only matches targets ending in `/cpu0`. If a script overwrites the field, checks that depend on its original value remain unresolved.

  A full board target can include a revision. For example, `CONFIG_BOARD_TARGET MATCHES "^kit@1[.]2[.]0/soc/cpu$"` matches `kit@1.2.0/soc/cpu`. The `[.]` matches a literal period. If the pattern uses a wildcard instead, the picker leaves the result unresolved.

  For `kit@1.2.0/soc/cpu`, the picker recognizes `soc/cpu` as `BOARD_QUALIFIERS`, `soc_cpu` as `NORMALIZED_BOARD_QUALIFIERS` and `kit_soc_cpu` as `NORMALIZED_BOARD_TARGET`. It checks the board, revision and full target from the same image first. Missing or conflicting information leaves the check unresolved.

  A board or SoC condition can also list literal alternatives. For example, `CONFIG_BOARD_TARGET MATCHES "(/cpu0|/cpu1)$"` matches targets ending in `/cpu0` or `/cpu1`. The anchor outside the parentheses applies to both alternatives. Check the build output for patterns with wildcards or nested groups.

  For SDK targets selected by board revision, the picker reads `CONFIG_BOARD` and `CONFIG_BOARD_REVISION` from the current image’s `.config`. For example, `CONFIG_BOARD_REVISION STREQUAL "1.0"` matches that revision and `STREQUAL ""` matches an explicitly empty value. A missing revision leaves checks that need its value unresolved.

  Numeric revisions are compared component by component. For revision `1.2`, both `CONFIG_BOARD_REVISION VERSION_LESS "1.10"` and `CONFIG_BOARD_REVISION VERSION_EQUAL "1.2.0"` are true. Use one to four components with up to nine digits each. Version comparisons with empty values, named revisions or dynamic expressions remain unresolved.

  When SDK target conditions or name templates reference `SOC_NAME`, `SOC_SERIES`, `SOC_FAMILY` or `SOC_TOOLCHAIN_NAME`, the picker reads the corresponding `CONFIG_SOC`, `CONFIG_SOC_SERIES`, `CONFIG_SOC_FAMILY` or `CONFIG_SOC_TOOLCHAIN_NAME` from the current image. Missing values or unresolved script overrides leave the target undecided.

  GNU and LLVM target rules can check the current image’s `CONFIG_ARCH` with exact tests such as `CONFIG_ARCH STREQUAL arm`, `CONFIG_ARCH IN_LIST cores` or `CONFIG_ARCH MATCHES "^(arm|xtensa)$"`. If that image has no configuration yet, the picker leaves the test unresolved. Board metadata alone cannot supply a missing configuration value.

  If the SDK script removes compilers from a known list with `list(REMOVE_ITEM)` before checking a target with `IN_LIST`, the picker uses the remaining entries. When the removed values cannot be determined statically, the affected test stays unresolved.

  For `list(FILTER)` with `INCLUDE` or `EXCLUDE`, the picker recognizes exact names such as `^(gnu|llvm)$`. If the filter depends on runtime variables, conditional branches or more complex regular expressions, the affected test stays unresolved.

  If the SDK clears its compiler list with `set(drivers "")` and then supplies names with `list(APPEND)` or `list(PREPEND)`, the picker uses the new list. With only `unset(drivers)`, a parent or cache entry may still be visible, so the result stays unresolved.
- **Use Clang for this application and board.** If LLVM is the only match and **Use LLVM / Clang** appears, click it. When both GNU and LLVM are available, select LLVM and choose **Apply**. In **Automatic** mode, recommendations leave the project’s choice intact. After configuration, the compiler list shows a target such as `LLVM · Clang · armv7m-none-eabi` when the SDK rules and the current build’s `.config` identify it. Otherwise the label stays at `LLVM · Clang`. The list gives priority to the C target specified by the SDK in `CMAKE_C_COMPILER_TARGET`, including a value passed through `triple`. For SDKs that guard the assignment with `if(triple)`, an empty string makes that condition false even though `if(DEFINED triple)` is true. If all assignments to `CMAKE_C_COMPILER_TARGET` in the SDK script are disabled by the current configuration or only clear the target, defining `triple` alone will not list LLVM as an option. Toolchain selection also reads explicit local boolean assignments in the target script. For example, `set(CONFIG_64BIT OFF)` disables the 64-bit branch while `if(DEFINED CONFIG_64BIT)` remains true. For `CONFIG_64BIT STREQUAL "y"`, toolchain selection compares the exact string. Neither `ON`, `1` nor uppercase `Y` matches lowercase `y`. This check leaves the build cache untouched. For GNU or LLVM targets built with `string(APPEND)` or `string(PREPEND)`, the extension combines known fragments in order. An unresolved fragment prevents the use of a partial target name. If the script replaces a target with `string(CONCAT)`, the extension recomputes the whole name and discards the old value even if the replacement cannot be resolved. Toolchain target detection also follows case changes made by `string(TOLOWER)` and `string(TOUPPER)`, including changes written back to the original variable. If the SDK lists alternative architecture names with `OR`, the extension checks each name and evaluates `AND` and `OR` conditions within the architecture branch using the current build configuration.
- **Keep multiple SDK versions.** Set the workspace’s `ZEPHYR_SDK_INSTALL_DIR` to the parent of your `zephyr-sdk-*` directories. Use the directory names to distinguish compilers with identical names. Select one and choose **Apply** to pass the specific SDK directory and toolchain to the build. An explicit project setting of `-DZEPHYR_SDK_INSTALL_DIR` takes priority over the workspace directory. Adding a trailing separator or a `.` segment to the same absolute path preserves your selection. On Windows you can also change the drive letter case or slash direction. When you add a second SDK, **Target compiler** shows the original compiler as **Pending selection** if it is still at the same path. Check the path and select **Apply** to pin the directory. If the compiler is missing, choose a replacement from the list.
- **Verify the switch.** To restore project settings, select **Automatic** and choose **Apply**. After changing SDKs or toolchains, use a fresh build directory or verify the application and target before choosing **Clear configuration**. Configure again. Check `CMAKE_C_COMPILER` in `CMakeCache.txt` and the source file’s command in `compile_commands.json`.

## Trace an option from the input file to the firmware

| Input | How Zephyr and CMake use it | Where to check |
| --- | --- | --- |
| `BOARD=mps2/an386` and the toolchain variant | The board and SoC identify the Cortex-M4 architecture. The toolchain variant finds the compiler, linker and companion tools. | Find `CMAKE_C_COMPILER` in the build directory's `CMakeCache.txt`, then find `-mcpu=cortex-m4` for `main.c` in `compile_commands.json`. |
| [zephyr/module.yml](../examples/onboarding/modules/greeting/zephyr/module.yml) | `name` identifies the module. `build.cmake: .` selects its root, while `build.kconfig: Kconfig` locates its option definitions. Both paths are relative to the module root. | Look for `onboarding_greeting` and its directory in the build directory's `zephyr_modules.txt`. |
| [Kconfig](../examples/onboarding/modules/greeting/Kconfig) and [enable-greeting.conf](../examples/onboarding/app/enable-greeting.conf) | The module declares a boolean that defaults to off. The application fragment sets `CONFIG_ONBOARDING_GREETING` to `y`. | In `zephyr/.config`, look for `CONFIG_ONBOARDING_GREETING=y` or `# CONFIG_ONBOARDING_GREETING is not set`. |
| [Module CMakeLists.txt](../examples/onboarding/modules/greeting/CMakeLists.txt) and [application entry point](../examples/onboarding/app/src/main.c) | When enabled, the module exports its public include directory, creates a Zephyr library and compiles `src/greeting.c`. The application uses the same flag to call its function. | `greeting.c` appears in `compile_commands.json` only when enabled. Running the resulting `zephyr/zephyr.elf` prints the module message. |

To port your own library, point `module.yml` at its CMake and Kconfig entry points. Add the actual source files with `zephyr_library_sources()`. Use `CONFIG_` in application fragments and omit the prefix when declaring the symbol in Kconfig. For a flag that should affect only this library, use `zephyr_library_compile_options(...)` after `zephyr_library()`. [Zephyr module integration](https://docs.zephyrproject.org/latest/develop/modules.html) · [Kconfig configuration and merging](https://docs.zephyrproject.org/latest/build/kconfig/setting.html)

## Repeat the build from a terminal

Activate a Python environment with the Zephyr dependencies and make sure CMake and Ninja are available. Set `ZEPHYR_BASE` to the Zephyr source root containing `VERSION` and `share/zephyr-package`. For an unregistered SDK, set `ZEPHYR_SDK_INSTALL_DIR` to the SDK root. If a workbench task uses different environment values from your terminal, set the terminal values separately. From the example copy, capture its absolute locations so the same variables work after changing directory.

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

**A · Existing west workspace.** In the same terminal, change to an initialized west workspace and run:

```sh
west build -b mps2/an386 -d "$lab/build/west-on" "$lab/app" -- "-DEXTRA_ZEPHYR_MODULES=$greeting" -DEXTRA_CONF_FILE=enable-greeting.conf
```

Arguments before `--` go to west; those after it go to CMake. `EXTRA_ZEPHYR_MODULES` appends the local module to the modules discovered from the manifest. Run `west build -d "$lab/build/west-on" -t run` to start QEMU. Press `Ctrl+A` followed by `X` to exit. [west build options](https://docs.zephyrproject.org/latest/develop/west/build-flash-debug.html)

**B · Standalone CMake with the SDK.** Return to the example copy. Supply the existing **module root** for `cmsis_6` on your machine, the folder containing `zephyr/module.yml`. You can copy its path from your file manager. In a fully offline build, `ZEPHYR_MODULES` must list all modules required by the selected board and application.

```powershell
$cmsis = (Resolve-Path (Read-Host 'cmsis_6')).Path.Replace('\', '/')
```

```sh
# Bash / zsh
printf 'cmsis_6: '; IFS= read -r cmsis
```

The following commands work in either shell. The quotes pass the semicolon-separated list to CMake as one argument.

```sh
cmake -S app -B build/sdk-off -G Ninja -DBOARD=mps2/an386 -DZEPHYR_TOOLCHAIN_VARIANT=zephyr "-DZEPHYR_MODULES=$cmsis;$greeting"
cmake --build build/sdk-off --parallel 4
cmake --build build/sdk-off --target run
```

Observe `Application only` and exit the emulator. Enable the feature and repeat:

```sh
cmake -S app -B build/sdk-off -DEXTRA_CONF_FILE=enable-greeting.conf
cmake --build build/sdk-off --parallel 4
cmake --build build/sdk-off --target run
```

To turn it off again, run `cmake -S app -B build/sdk-off -DEXTRA_CONF_FILE=` and rebuild. To reproduce a first configure, select a new build directory. [Specifying modules without west](https://docs.zephyrproject.org/latest/develop/modules.html#without-west)

**Choose a debug optimization level.** The sample [debug.conf](../examples/onboarding/app/debug.conf) enables `CONFIG_DEBUG_OPTIMIZATIONS`. To enable both the module and debug optimizations, enter `EXTRA_CONF_FILE=enable-greeting.conf;debug.conf` under **Additional CMake definitions**. Alternatively, run the two commands below after path B. In `compile_commands.json`, inspect the command for `greeting.c`. The GNU toolchain in this example added `-Og`. The job count controls parallel compilation. The optimization setting changes the machine code.

```sh
cmake -S app -B build/sdk-off "-DEXTRA_CONF_FILE=enable-greeting.conf;debug.conf"
cmake --build build/sdk-off --parallel 4
```

**C · Use an external GNU cross-compiler with CMake.** Install an Arm GNU bare-metal toolchain for your host with Cortex-M4 support. Verify that `arm-none-eabi-gcc --version` works in this terminal. Derive the tool prefix, including its final hyphen, from the executable:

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

`CROSS_COMPILE` looks like `…/bin/arm-none-eabi-`. Zephyr uses it to locate gcc, ld and objcopy. `CMAKE_C_COMPILER` records the executable CMake selected. A partial installation with only gcc may fail at link or image generation time. [Zephyr external cross-compiler interface](https://docs.zephyrproject.org/latest/develop/toolchains/other_x_compilers.html)

For boards that share a workspace, you can set a separate prefix per board. For example, `mps2/an386` uses `CROSS_COMPILE_mps2_an386`. Compiler recommendations check the current CMake cache, including new `-D` values, before the environment. Each source gives the board variable priority over the general `CROSS_COMPILE` value. An explicitly empty board prefix prevents a fallback recommendation.

For an image with `CONFIG_CPP=y`, automatic recommendations for external `CROSS_COMPILE` toolchains require `gcc` and `g++` with the same prefix in the same directory. C-only images require just `gcc`. You can still specify a compiler manually.

On Windows, the same compiler directory can use different capitalization in `PATH` and `CROSS_COMPILE`. It appears once in automatic recommendations. Manually entered paths keep their original spelling. When entering a prefix ending in a dash, you can enclose a directory containing spaces in `PATH` or the full `CROSS_COMPILE` prefix in double quotes.

## Verify the result and troubleshoot

**LLVM linking fails on Windows.** In tests with Zephyr SDK 1.0.1 and LLVM 19.1.7, `ld.lld.exe` could fail with `command failed due to signal`, heap corruption or `0xC0000374`. If you see these symptoms, try a fresh build directory. Enter `CMAKE_EXE_LINKER_FLAGS_INIT=-Wl,--threads=1` under **Additional CMake definitions**, then configure and build again. If this setting already has a value or the project explicitly sets `CMAKE_EXE_LINKER_FLAGS`, append a space and `-Wl,--threads=1` to the existing value. Keep the other flags. `_INIT` only takes effect when CMake creates the cache. This optional flag limits linker threads only. The extension does not add it automatically.

All three builds below produced an ELF and the expected QEMU serial output on Windows 11 with Zephyr 4.5.0-rc1 and `mps2/an386`. Both standalone CMake builds used a Python environment without west installed.

| Build | Compiler recorded by CMake | `greeting.c` translation units | QEMU startup output |
| --- | --- | --- | --- |
| west + Zephyr SDK 1.0.1, option on | `arm-zephyr-eabi-gcc` | 1 | `Hello from the local module` |
| CMake + Zephyr SDK 1.0.1, option off | `arm-zephyr-eabi-gcc` | 0 | `Application only` |
| CMake + external Arm GNU 10.3.1, option on | `arm-none-eabi-gcc` | 1 | `Hello from the local module` |

If Kconfig reports an undefined symbol, locate the module in `zephyr_modules.txt`, then check the Kconfig path in `module.yml`. If a build succeeds but the feature stays off, check the value in `.config` and the order of configuration fragments. If the Zephyr version tested here splits a Windows build path containing spaces into multiple input files or reports an `-imacros` error, retry in a new build directory with no spaces in its path. The same sources built successfully in that directory.

To port this application to your own board, see [Add a board and SoC](hardware-port.en.md).

[简体中文](cmake-integration.md) | **English**
