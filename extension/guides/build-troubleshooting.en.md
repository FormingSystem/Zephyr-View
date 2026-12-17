# Troubleshoot a build

[简体中文](build-troubleshooting.md) | **English**

Choose **Open Build** in the sidebar. Keep the current task output and start with the symptom you see.

| Symptom | Where to start |
| --- | --- |
| Wrong application, board or compiler | [Check the target and directory](#check-the-target-and-directory) |
| You edited a file. Do you need to clear the configuration? | [Choose the next action](#choose-the-next-action) |
| Configuration succeeds but a feature or peripheral stays unchanged. | [Compare inputs and generated files](#compare-inputs-and-generated-files) |
| The task fails and ends with just an exit code. | [Find the first error](#find-the-first-error) |

## Check the target and directory

1. Check **Application**, **Board and CPU** and **Build directory**. Compare full paths for applications with the same name. On a multicore board, check the CPU qualifier.
2. Expand **Command preview** and compare the directory arguments with the task terminal. With direct CMake, the configure command’s `-B` and the build command’s `--build` should point to the same directory. With west, compare `-d` in both commands.
3. Check `BOARD` and `ZEPHYR_BASE` under **Build variables**. A value marked **Last configuration** comes from `CMakeCache.txt`. After a successful configure, check the full path in `CMAKE_C_COMPILER`.

If the directory belongs to another application, board or source tree, choose a fresh directory and configure again. Separate directories also help you [compare toolchains](cmake-integration.en.md#switch-between-gnu-llvm-and-sdk-versions) when changing compilers or SDKs.

## Choose the next action

| What changed | Action |
| --- | --- |
| You edited existing C/C++ source files for an already configured target. | Choose **Build** to run an incremental build in the same directory. |
| You added a configuration fragment, changed an overlay or edited CMake arguments. | Apply the changes, choose **Configure**, then choose **Build** after configuration succeeds. |
| The same target needs a fresh configuration cache. | Verify that the directory belongs to the target, then choose **Clear configuration**, **Configure** and **Build** in order. |

**Clear configuration** immediately removes generated configuration files for this target, including any existing `CMakeCache.txt`, `zephyr/.config` and `zephyr/zephyr.dts`. It keeps application sources and compiled object files. Choose another build directory to preserve previous results for comparison. If the button is disabled, wait for running tasks to finish, then check workspace trust and directory ownership.

## Compare inputs and generated files

Expand **Devicetree and application configuration**. Check the selected fragments, overlays and [merge order](../GETTING_STARTED.en.md#choose-configuration-files-and-their-merge-order). Choose **Apply** and configure again. Once configuration succeeds, expand **Build outputs** and choose **Open** beside the relevant file.

- For **Kconfig**, try enabling the greeting module in the introductory example. Look for `CONFIG_ONBOARDING_GREETING=y` in `zephyr/.config`. If that line is missing, look for the module in `zephyr_modules.txt`, then check the configuration fragments and dependencies. [Try the exercise](../GETTING_STARTED.en.md#change-an-option-and-check-the-firmware)
- For **devicetree**, find the target node in `zephyr/zephyr.dts` and check the property you changed. If the console still uses the old serial port, see which node `zephyr,console` points to under `chosen`. [Check the serial setting](manual-lookup.en.md#check-the-serial-setting)

Correct the project fragment or overlay. The next configure regenerates these outputs.

## Find the first error

If the task has yet to start, resolve the items under **Before configuring** or **Before building**. If the task failed, choose **View task output** beside the failure message. Scroll up to the first error that names a file, symbol or tool path.

For example, if you see `undefined reference`, identify the symbol. If a local module defines it, check the option that enables the module. If the build generated `compile_commands.json`, look there for the source file containing the definition. If the file is listed, check the preprocessor conditions around the definition and which target links it.

Retry the failed step and check that the original error is gone. After a successful build, verify `zephyr/zephyr.elf` under **Build outputs** for the current directory.

[简体中文](build-troubleshooting.md) | **English**
