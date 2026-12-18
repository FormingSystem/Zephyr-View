# Workspace, environment setup and build review

[简体中文](environment-workspace-build.md) | **English**

Work down the **Workspace** page. Confirm the open folder, select host tools, Python, Zephyr sources and the toolchain, and check the values passed to the build process. The optional west workspace and manifest appear below. Use **Build** to select the application, board and CPU, build directory and build method. Each setting shows its effective source. Edit, restore inheritance or rescan beside the setting. Existing projects can start on the Build page.

This review identifies working host features, example actions in the browser prototype and outstanding work. The tables describe acceptance checks. The results section records the checks performed. Project files and commands refer to the user's current checkout.

For automatic discovery, saving detected settings, native selection dialogs and path resolution, see [Local selection and discovery](local-selection.en.md).

## Choosing and acquiring host tools

Each tool row shows the executable, origin and availability. Opening the page checks the local system only. Download and installation are separate actions. Host tools run on the machine hosting the extension. Cross-compilers follow the selected board and toolchain.

| Scenario | Action and acceptance criteria |
|---|---|
| Several copies are available | Prefer an explicit selection. Python and west next check project virtual environments. Then check tool directories, process PATH, updated system and user PATH, registered installations, standard platform locations and SDK host tools. Verify the build uses the same program. |
| A selected file moved | Show the invalid path and offer reconfiguration or inheritance. Never silently substitute a program with the same name. |
| Tools were installed while VS Code was running | Return to Workspace or select Detect again. Verify the WinGet alias can report its version. Find the actual 7-Zip command in its registered directory. Shell integration alone is insufficient. |
| An SDK or offline bundle is available | List host tools actually present. Verify the selected executables and their versions. Preserve companion files and keep target binaries off the host PATH. |
| Only a download is needed | Select a destination, display cancellable progress and verify SHA-256 before keeping the file. Protect existing files on failure. Offer only available actions when no verified download exists. |
| Ready to install | Confirm before launching the installer. Verify its executable and version. Stop writing settings after a workspace switch. Only explicit external links open a browser. |

## 0.5.10 Target compiler

Find **Target compiler** below Board and CPU on the Build page. Source and toolchain on the Workspace page manages the shared SDK and toolchain variant. Selecting the external GNU toolchain there lets you set the default executable prefix for the workspace. Automatic mode follows the project and Zephyr. Before configuration, the board metadata supplies architecture evidence. After configuration, check `.config` and the compiler recorded by CMake. Applying a candidate manually binds it to the current workspace folder, application and board. Original project arguments remain available when automatic selection is restored. When changing the compiler for an existing target, use a new build directory to retain the old build for comparison.

| Windows acceptance case | Observation |
| --- | --- |
| CMake, Cortex-M3 | With no explicit SDK directory, discovery found the ARM GNU compiler in a CMake-registered SDK. After configuration, the test checked `CMAKE_C_COMPILER` and generated an ARM ELF. |
| west, `qemu_x86/atom` | The local SDK provided `x86_64-zephyr-elf-gcc`. Zephyr selected 32-bit target options for the board and produced an i386 ELF. |
| External GNU toolchain | A separate ARM Embedded GCC installation configured and built the application. The CMake cache pointed to the external executable. |
| Out-of-tree board | Selecting the custom root or its `boards/` directory allowed both discovery and a real build to find the board. Additional roots can be removed individually. Process and project roots remain in the search path. |

[Recommendation before configuration (1920×1080)](installed/build-compiler-detected-0.5.10.png) · [Actual compiler after configuration (1920×1080)](installed/build-compiler-confirmed-0.5.10.png)

## Environment setup in the workspace

| ID and feature | Interaction and rationale | Implementation and gaps | Acceptance check |
| --- | --- | --- | --- |
| ENV-01 Tool discovery | List host tools by name with their effective path, source, status and a selection action on the same row. Show executable discovery and version verification separately so an unexpected PATH entry is easy to diagnose. | Discovers CMake, Ninja, Git and DTC from the host PATH and accepts an installed executable. Current detection checks whether the file is executable. Tool version and minimum-version checks are pending. | Put executables of the same name in different directories and override one tool. Tasks use the selected program. Restoring inheritance redisplays the inherited path. Check effective path and actual version independently. |
| ENV-02 Python and west | Group interpreter, virtual environment, west and dependencies. Offer distinct actions to create, select and repair a virtual environment. | Searches the workspace `.venv` and PATH, and accepts a specific interpreter or west executable. Creating environments, checking checkout-specific Python dependencies and installing from a local wheel directory were design proposals at this stage. | Check `.venv/Scripts` on Windows and `.venv/bin` on Linux. After choosing offline packages, preview the interpreter and package source. Verify imports using that interpreter after installation. |
| ENV-03 Zephyr source selection | Show `ZEPHYR_BASE` and explain the application's CMake package lookup. Accept a user-downloaded checkout. | A local source directory can be selected. Board discovery uses its scripts. An existing directory alone does not establish that the checkout is usable. | Choose a valid checkout and an ordinary directory. For the latter, identify missing source markers. After configuration, check the actual `ZEPHYR_BASE` in the target cache. |
| ENV-04 SDK and separately installed toolchains | Select board and CPU first. Determine architecture from board metadata or the target's `.config`, then recommend a compiler using the selected Zephyr version and installed SDK components. | Automatic follows the project and Zephyr. The target picker can apply a local candidate or browse for an external GNU compiler. `CROSS_COMPILE` is for the external GNU prefix. SDK archive import was still pending. | Check recommendations for ARM, x86 and RISC-V boards and confirm `CMAKE_C_COMPILER` after successful configuration. The original build and additional arguments remain available when choosing a custom GCC, switching apps or boards, or reverting to automatic. |
| ENV-05 Overrides, inheritance and scope | Put variable name, effective value and source on the same row. Users should be able to tell which settings persist across workspace or target changes. | VS Code workspace state stores environment overrides per open folder. Build arguments are scoped separately per application directory. Applications in one open folder share environment overrides. The UI should describe this scope accurately. | Switch between two applications in the same workspace, then open another workspace and compare values. Restore inheritance and compare process and original system values. System settings remain intact. |
| ENV-06 Online and offline setup | In one workspace section show missing components, available local sources and the download plan. User actions initiate network access. | Installed SDKs, existing virtual environments and local tools are selectable. At this stage the browser prototype represented acquisition and installation plans for OS packages, wheelhouses and SDK archives. | Generate an executable with all dependencies present and networking disabled. Repeat offline installation with one wheel removed. Report the missing package in place. Check for the required compiler when only a `minimal` SDK is supplied. |

Zephyr's installation guide treats host dependencies, Python and SDK setup separately. An SDK can be installed in a custom directory, and some distributions require a separate compiler for the target architecture. Applications that locate Zephyr with `find_package(Zephyr REQUIRED HINTS $ENV{ZEPHYR_BASE})` can use a local checkout. Install offline Python dependencies from a local package collection using the selected interpreter's pip. [Zephyr setup](https://docs.zephyrproject.org/latest/develop/getting_started/index.html) · [Zephyr SDK](https://docs.zephyrproject.org/latest/develop/toolchains/zephyr_sdk.html) · [Other cross compilers](https://docs.zephyrproject.org/latest/develop/toolchains/other_x_compilers.html) · [Zephyr CMake package lookup](https://docs.zephyrproject.org/latest/build/zephyr_cmake_package.html) · [Installing local packages with pip](https://pip.pypa.io/en/stable/user_guide/#installing-from-local-packages)

The extension host discovers and starts programs. The page consumes their effective values. Tool versions shown in the design prototype are examples. [Environment overrides](../../extension/environment.js) · [Workspace tool discovery](../../extension/workspace.js) · [Page rendering](../../extension/media/setupViews.js) · [Environment and workspace prototype](../setup-design.js)

## Managing a west workspace

| ID and feature | Interaction and rationale | Implementation and gaps | Acceptance check |
| --- | --- | --- | --- |
| WS-01 Open and locate | List the topdir, manifest file and local configuration. A standalone application can prepare a CMake environment without a west workspace. | Searches ancestors of the open directory for `.west/config`, resolves `manifest.path` and `manifest.file`, and can open the source file. | Open a subdirectory of the manifest repository and resolve the same topdir. Open the right manifest when it has a custom name. Continue to a CMake build for a standalone application. |
| WS-02 Initialize | Choose a local manifest repository or remote URL on the workspace page, inspect destination, file and revision, then confirm. | The prototype demonstrates `west init -l` and `west init -m … --mr …`. The host supported opening an existing workspace at this stage. Local and remote initialization tasks and error feedback were pending. | In fresh temporary directories, initialize from a local manifest and from a tagged remote respectively. Read each generated `.west/config`. The local initialization should work offline. |
| WS-03 Effective manifest | Identify the manifest source. For imports and group filters, show the effective projects and how they were resolved. | Resolves projects, default revisions and remote URLs in the root YAML. The module page can enumerate effective projects with west in a trusted workspace. Workspace counts, the first five entries, and offline fallback come from the root manifest. Fallback reasons and missing imports still need to be shown. | Compare an import-only root with two imported projects against `west list`. Remove the local content required for import. Distinguish a read failure, partial manifest and a genuine zero-project result. |
| WS-04 Change manifest or disassociate | Offer a switch next to the current manifest. Identify the configuration and scope affected, then resolve the workspace again. | Opens the configuration source. Structured changes to `manifest.path/file` and disassociation were in the prototype. Host preview, save and refresh were pending. | Switch to a second local manifest and check its projects appear. Cancel and verify original file contents. Disassociating changes the extension context only. The project directory remains usable. |
| WS-05 Check and sync | Separate read-only checks from updates that write to disk. Before syncing, list affected projects, manifest revisions and local state. | Can run `west list` as a VS Code task. The modules feature handles individual project sync. The prototype's full-update preview still needs a real plan. | Checking leaves each module HEAD intact. Preview a sync of two modules in a temporary workspace and cancel. Verify local commits remain intact, then compare actual updated projects with the preview. |

west distinguishes local initialization, initialization from a manifest repository and updating manifest projects. The interface uses those verbs and the names `manifest.path` and `manifest.file`. All these operations can stay in the workspace. [Built-in west commands](https://docs.zephyrproject.org/latest/develop/west/built-in.html) · [west manifests](https://docs.zephyrproject.org/latest/develop/west/manifest.html) · [Workspace host](../../extension/workspace.js) · [Tasks and effective manifest](../../extension/workbench.js)

## Build target, configuration and execution

| ID and feature | Interaction and rationale | Implementation and gaps | Acceptance check |
| --- | --- | --- | --- |
| BUILD-01 Build method | Choose west or CMake and update target and command preview together. CMake supports standalone applications using the chosen local toolchain. | Saves the method per open folder. Defaults to west if a west root exists, otherwise CMake. Both paths use one plan for preview and execution. | Create a standalone environment without `.west`. CMake configuration and build must work. Switch to west without a workspace and check the button lists the missing prerequisite. |
| BUILD-02 Application directory | Offer the native folder dialog first, manual path entry and fuzzy selection by candidate name or path. | Scans for applications using the workspace, source directory, candidate markers and `CMakeLists.txt`. Browsing manually checks only for CMakeLists, so ordinary CMake projects may pass the initial filter. | Search and select two identically named samples by path. Esc retains the previous application. For an ordinary CMake project, explain how to verify its Zephyr package declaration. |
| BUILD-03 Board, CPU and revision | Expand search on the target row and retain the fully qualified target name. Qualifiers come from the hardware model of the selected release. | west prefers its board enumeration. CMake uses the checkout's `scripts/list_boards.py`. Older west fallback may provide board names only. Add or remove workspace `BOARD_ROOT` on the board row. An out-of-tree board from roots merged with process and explicit CMake roots passed configuration and build. Verify revisions and module-supplied roots against the actual project. | Select each CPU or revision on a board and check the full `BOARD` in the command. Add an out-of-tree board, find it, then verify it configures successfully. |
| BUILD-04 Build directory and generator | Use the native folder dialog to select or create a build directory. For an existing tree, read its generator and application. Explain directory changes beside a conflict. | Refuses reuse when the application or qualified board conflicts with the cache. Preserves the existing generator. A new directory respects the process `CMAKE_GENERATOR` and otherwise uses the extension's existing Ninja default. | Configure a Ninja Multi-Config tree twice and confirm its generator persists. A fresh directory without an explicit generator should use Ninja. Retain the old directory when switching boards. |
| BUILD-05 User definitions and module arguments | Give existing user `-D` values a dedicated place alongside the picker. Board selection and automatic module arguments must preserve the user's input. | Supports one definition per line, typed keys and conflict detection for a manually specified BOARD. A user definition takes precedence over the generated module list. Deselecting the last module can leave a stale cache value. | Save an existing `CONF_FILE` and switch boards. Check the original text persists. Deselect all automatic modules, reconfigure and inspect the cache. A fix needs to distinguish generated values from explicit user settings. |
| BUILD-06 Configure, build and menuconfig | Provide separate configuration and build actions. Update the preview as inputs change and identify missing prerequisites. menuconfig uses the configured tree. | west configures with `build --cmake-only`, CMake with `-S/-B`. They invoke `west build -t menuconfig` and `cmake --build … --target menuconfig` respectively, in the VS Code task terminal. | Remove the board and inspect the configure button's explanation. Configure, build and open menuconfig. Verify the build directory and inspect its `zephyr/.config`. |
| BUILD-07 Inputs and artifacts | Show inputs for the selected app, and outputs for the current app, board and build directory. Support inspecting configuration, expanding the devicetree and locating ELF. | File discovery now follows target selection. After an application or board change, list inputs from the selected app defaults and explicit configuration/overlay arguments. For matching targets, show cached records and artifacts. Open generated `.config` and `zephyr.dts` read-only. | Switch between apps A and B with distinct configurations. Show B's inputs before configuration and hide A's old results. Switching back restores A's results. |
| BUILD-08 Multiple images and target operations | Show an operation when an image, runner or test entry supports it. Identify the domain and build directory. | At this stage the model focused on one build tree. Prototype multi-image/domain and Twister scenarios still needed independent integration and verification. Debug launch has its own entry in the VS Code sidebar. | On a dual-image sysbuild project, verify domain, board, ELF and runner ownership, then exercise the applicable operations on each domain. |

Zephyr build commands distinguish application, target, build directory, configuration and artifacts. The extension's searchable list follows VS Code picker conventions for search, confirm and back. Preserve a CMake generator once it is recorded in a build tree. An explicit environment value applies to new trees. [Zephyr application development](https://docs.zephyrproject.org/latest/develop/application/index.html) · [Building and debugging with west](https://docs.zephyrproject.org/latest/develop/west/build-flash-debug.html) · [Board hardware model](https://docs.zephyrproject.org/latest/hardware/porting/board_porting.html) · [VS Code pickers](https://code.visualstudio.com/api/ux-guidelines/quick-picks) · [CMake generators](https://cmake.org/cmake/help/latest/variable/CMAKE_GENERATOR.html) · [CMAKE_GENERATOR environment variable](https://cmake.org/cmake/help/latest/envvar/CMAKE_GENERATOR.html)

Review build plans, discovery, cache reading and page entry points independently. [Plans and candidate discovery](../../extension/buildSetup.js) · [Reading CMake and runner metadata](../../extension/target.js) · [In-page picker](../../extension/media/targetPicker.js) · [VS Code tasks](../../extension/workbench.js)

## Interaction review sequence

1. Open the workspace in a narrow viewport and on a 1920 × 1080 desktop. Switch through the four environment categories. Read the category, effective value and source in the same column. Switch languages and themes. Long paths should stay clear of buttons and reveal their full value on focus.
2. Prepare two build directories for the same local project. Select the same application and target in west and CMake. Compare commands and artifacts. Change just one board or environment setting at a time and trace it through the command, cache and output.
3. In a fresh temporary directory, try read-only checks, initialization, offline dependency installation and disassociation. Identify prototype-only operations in the acceptance record. Prototype fixture data does not demonstrate host execution.

### Variable values and provenance

| Action | Expected result |
| --- | --- |
| Inspect `ZEPHYR_BASE` in Workspace, temporarily apply the detected value, then save it to the workspace | The full path is readable each time. The source identifies the original source, temporary detection or saved setting. A variable available only in cache still says the process has no value. |
| Add `MY_OPTION:BOOL=OFF` under Build variables. After configuring, change it to `ON` | The pending value shows `ON`. The target cache retains `BOOL` and `OFF`. The preview shows the inputs for the next configuration. |
| Set `COUNT=0` and `EMPTY=` individually, then switch to a new build directory | Both explicit values are readable. The new directory reports no cached value. The old cache remains associated with its target. |

## Results from this review

On Windows, the extension's build plan drove real CMake in a temporary directory containing spaces. A new tree used `CMAKE_GENERATOR=Ninja Multi-Config`. After removing the environment variable and reconfiguring and building the same directory, the cache retained Ninja Multi-Config. In a second fresh directory without an explicit generator, both configuration and build used Ninja. The test also checked that west arguments were free of CMake's `-G`. A small CMake project that required no compiler isolated generator behavior.

On the same machine, the official `samples/hello_world` and `qemu_cortex_m3` used local Zephyr 4.5.0-rc1, Zephyr SDK 1.0.1, an existing Python virtual environment and local modules. The extension's `describe` generated task arguments for one temporary west build tree and one CMake tree. Both configured, compiled and produced `zephyr/zephyr.elf`. The test supplied simulated VS Code path and state inputs and invoked actual local tools. Board execution, QEMU, debugging and a Linux rerun were outside this round.

BUILD-07 also used two temporary applications. A's cache included a custom configuration, generated devicetree and ELF. Switching to B showed only B's inputs. Explicit typed `CONF_FILE:STRING` and `DTC_OVERLAY_FILE` opened the corresponding files for B. Switching only the board also hid old artifacts. A's configuration, CMake cache and generated files matched their pre-test contents.

## 0.5.9 Build workflow

The previous version was measured in a 1920×1080 VS Code window with a 763-pixel-high editor area. At 1163 pixels wide, the page was 1837 pixels tall and the command preview began at pixel 1614. A 620-pixel split still required scrolling past a separate Project actions panel to reach the preview. Directory buttons and long paths competed for space on the same row.

| Action | Design decision and acceptance check |
| --- | --- |
| Choose method and target | west and CMake share a row of radio controls with arrow-key navigation. Then choose application, board and build directory. Overwide field groups wrap as units, keeping argument labels and button text whole. |
| Configure, build and troubleshoot | Place actions below the target. Show missing prerequisites and available remedies per action. Retain the target, exit status and link to task output on build failure. |
| Verify what will run | The command disclosure shows the actual working directory, program and individual arguments. When running from the application root, show `.` as its short path. Check arguments with spaces, quotes, empty values and values marked sensitive separately. |
| Compare arguments, files and artifacts | Collapse secondary information by purpose. During host refresh retain expanded sections, unapplied arguments, caret and active search candidates. Refresh must not select a board. |
| Customize and resize | Three density settings share CSS variables. Preview density and theme in the title bar and apply them to VS Code user settings. Browser and extension reuse the same controls. The host runs real tasks. |

When following the host theme, use its editor, button, border and focus colors. Inspect text, selection and keyboard navigation in standard and high-contrast themes. [VS Code webview design guide](https://code.visualstudio.com/api/ux-guidelines/webviews) · [Webview theme API](https://code.visualstudio.com/api/extension-guides/webview#theming-webview-content)

### Checks with the installed extension

Two layouts used the same `hello_world` project in a 1920×1080 Windows VS Code window. The Chinese light workbench had 1178×763 CSS pixels and the English dark split editor had 590×763. Closing secondary sections made the content fit exactly, without horizontal or vertical overflow in either. The three actions on the wide application row took 273 pixels in total, leaving 643 for the path. Long paths, expanded sections and larger fonts still scrolled normally. The prototype also checked document width on all four pages at 320, 390, 620, 1100 and 1920 pixels.

west and CMake each used an empty build directory. Both tests followed the missing-board prompt into search, selected `qemu_cortex_m3`, configured and compiled an ELF. Checks covered Tab navigation, arrow keys on radio buttons, appearance preview and cancellation, appearance persistence across projects, and switching the host between light, dark, high-contrast light and high-contrast dark. Source and installed contents were compared. Native UI tests in this round ran on Windows.

[Chinese light workbench screenshot](installed/build-workbench-zh-0.5.9.png) · [English split editor screenshot](installed/build-workbench-split-en-0.5.9.png)

### Implementation boundaries

`build_page` owns actions and missing-prerequisite entries on the build page. `build_view_state` retains expanded sections and focus per workspace, application, board, build directory and method. Prototype and extension share build controls, command rendering and styles. The prototype uses example data, while the extension reads real task arguments. The extension host constructs and executes tasks.

`workbench_appearance` manages preview, cancel and apply in the appearance dialog. `appearance_settings` writes only the selected appearance fields. Appearance changes also work without an open project and do not require rescanning devicetree, modules or tools. The prototype stores preferences in the browser.

## 0.5.37 Build page checks

The test used a mixed C and C++ application targeting `mps2/an386` in VS Code on Windows 11. We opened Build from the Activity Bar and measured the top of its Build button relative to the editor content area, both in a narrow window and on a 1920×1080 desktop.

| Editor viewport | Build button top in 0.5.36 | Build button top in 0.5.37 |
| --- | ---: | ---: |
| 612 × 594 | 1004 px | 237 px |
| 1562 × 984 | 841 px | 252 px |

In the light theme the board list marked `mps2/an386` as **Current**, and searching for `mps2an386` found that board. In the dark theme the Build page compiled the application to an ELF. Starting the selected launch configuration connected Microsoft C/C++ and GNU GDB to QEMU and stopped at a breakpoint in `main` in `c_sensor.c`. A separate project containing only source files reported the missing `CMakeLists.txt` beside Configure. Its recovery action opened the application search on the same page.

After selecting two Kconfig fragments with the same filename, `CMakeCache.txt` listed `prj.conf`, `profiles/release/logging.conf` and `profiles/bringup/logging.conf` in that order. The last fragment set `CONFIG_LOG_DEFAULT_LEVEL` to 3. Restoring project settings and reconfiguring restored both the cache and `.config`. The native window also verified single-file DTS selection and cancelling an overlay selection. [Build page](installed/build-workflow-0.5.37.png) · [Board selector](installed/build-picker-0.5.37.png) · [Configuration files and merge order](installed/build-input-files-0.5.37.png)

## 0.5.4 Installation acceptance

| Scenario | Observed in VS Code |
| --- | --- |
| Windows, Chinese, existing build directory | Opened at Workspace. Navigation order was Build, Workspace, Project configuration and Modules. Workspace inherited Zephyr and SDK paths from the VS Code process, read board and toolchain from the target cache and identified each source. |
| CMake, existing cache | Built a `qemu_cortex_m3` ELF from local Zephyr 4.5.0-rc1 `hello_world`. After applying `CMAKE_BUILD_TYPE=MinSizeRel`, the build page still showed the previous `Debug`. Clicking Configure updated both the on-disk cache and UI to `MinSizeRel`. |
| Windows, English, new build directory | Before first configuration the board, CMake `-G Ninja`, explicit `OFF`, `0` and an empty string were visible. Workspace and Build both indicated which values already had a source. |
| west workspace | Writing west `build.generator` in an isolated test workspace made the UI show `Ninja Multi-Config` and its source. The board matched `-b`. This case verified reading configuration. |
| Switch application or build directory | Regression cases cover another app, another board, a copied cache and a cache lacking identifying metadata. Cached board defaults and variables apply only to their matching target. |

See the [1920×1080 workspace screenshot](installed/variables-environment-0.5.4.png) and [1920×1080 build screenshot](installed/variables-build-0.5.4.png). Run `node --test tests/buildVariables.test.js tests/environmentValues.test.js` at the project root to recheck the variable discovery rules.

[简体中文](environment-workspace-build.md) | **English**
