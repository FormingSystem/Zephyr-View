# Visual development requirements review

[简体中文](visual-development-audit.md) | **English**

**Baseline: 0.5.26 at `cb40367`.** The graph can already change the stack and priority of two threads and the parameters of one concurrency object. The generated samples build and run. Developers still cannot draw a third thread or connect two queues into a processing pipeline. That is the first gap for a dedicated programming surface. [Thread studio acceptance](thread-studio.en.md)

## Capabilities and gaps

| Historical requirement | Evidence in 0.5.26 | Work or verification outstanding |
| --- | --- | --- |
| Choose the application, board, Kconfig and devicetree visually | The project configuration tree supports expansion, search, pan, zoom, centering, full screen and moving to a separate window. Fragments can be staged, saved as copies and applied after confirmation. Reconfiguring two ARM applications confirmed the requested UART property. [Configuration graph](configuration-modules.en.md) | The base DTS comes from the project. Complex arrays and phandles expose their expressions. The graph lacks a complete Kconfig dependency view and generated editors for all binding-defined properties. |
| Author a multithreaded program in a diagram | Three exercises cover message queues, semaphores and mutexes. Each supports static or runtime thread creation. All six combinations built with CMake without west and ran on QEMU. [Firmware verification](thread-studio.en.md) | Each exercise fixes two threads and one object. The author cannot add, remove or rename them, or specify a thread's ordered operations across multiple objects. |
| Save, reopen and continue editing | The workbench retains draft parameters. Export creates a new application and refuses an existing directory of the same name. [Export implementation](../../extension/threadStudioHost.js) | Exported C applications lack a program graph document that can be reopened. The configuration page's writeback applies to configuration inputs such as `.conf` and `.overlay`. |
| Understand tasks, objects, inputs and outputs starting at an entry point | Static and runtime thread registrations, direct calls and arguments have source locations. Object-name matches help find readers and writers. Four static diagnostics have source positions and review instructions. [Analysis rules](thread-studio.en.md) | Unknown preprocessor conditions, cross-file aliases and function pointers leave unresolved candidates. Round-trip editing of arbitrary C, whole-program race detection and proof of deadlock are outstanding. |
| Inspect a thread and its observed call stack | Cortex-Debug with QEMU stopped in the receiver and reported `consumer_entry`, `z_thread_entry` and `value = 42`. Resuming clears the frames. [Protocol and screenshot](thread-debug-protocol.en.md) | This configuration reported one CPU context. Matching multiple RTOS threads on hardware, disambiguating identical symbols across images, and collecting scheduling timelines and stack high-water marks require separate evidence or implementation. |

## Acceptance path for a dedicated programming canvas

Use three threads to exercise program design. A sampler sends to queue A. A processing thread receives from A before sending to B. A display thread receives from B. Start from a small example or build the graph by adding and removing threads and objects.

1. Select threads, kernel objects and directed operations. Show the corresponding Zephyr API and the order within each thread beside the graph. A queue send copies a payload, a semaphore transfers a permit, and a mutex protects a shared resource. The three relationships should communicate these different contracts. [Message queues](https://docs.zephyrproject.org/latest/kernel/services/data_passing/message_queues.html) · [Semaphores](https://docs.zephyrproject.org/latest/kernel/services/synchronization/semaphores.html) · [Mutexes](https://docs.zephyrproject.org/latest/kernel/services/synchronization/mutexes.html)
2. Reconnect a send from A to B and reorder operations in the processing thread. Check the object arguments, calls and order in the C preview. Try duplicate names, references to removed objects and a message operation on a semaphore. Check that problems are identified at their source and prevent invalid export.
3. Save a graph copy, close it and reopen it. Compare threads, objects, parameter values, references and ordered operations. Modify the copy and check the original. Export into a new application directory. Verify that a destination containing an earlier, hand-edited application is protected.
4. Restore a runnable graph, build it through the existing CMake or west workflow, observe emulator output, and inspect the actual values at a breakpoint. Arrows in the preview express calls. Operations have a local order within their own thread. Use execution evidence for inter-thread scheduling order.
5. Follow the same workflow at 1920×1080 and in a narrow editor. Common actions should be discoverable beside their objects. Collapsing code or properties should release space for the graph. Use pan, zoom and recenter to recover an off-screen selection. Verify the dedicated editor page and separate desktop window individually.

When adding FIFOs, events or work queues, specify ownership, blocking conditions and callback context, and exercise each with a runnable example. Keep the standard generated Zephyr entry points usable by teammates who build, debug and read the C without the graph editor.

## Visual programming and execution playback

The program editor places the component library on the left, the diagram in the center and the inspector on the right. Start at `main`, a thread, a function or a kernel object, then follow the selected function through conditionals, loops and calls. The inspector shows context, parameters and the corresponding C source. Queue arrows follow data, while semaphore arrows follow permits. Driver steps call an adapter implemented in C. Devicetree and Kconfig belong in the project configuration editor.

The recorded example ran on `mps2/an386` under QEMU. A static thread sends 42 to a queue. The receiver enters the conditional path in `scale` and computes 84. The program and console share fingerprint `d6617b87ac27451a`. The current v2 capture has 18 events, including `relay` entering `scale` with 42 and returning with 84. The historical v1 capture has 17 events and records this call only on return. Open the interactive example to replay the execution or step through individual operations and their C source. Playback speed sets the display interval. Without timestamps or sequence numbers, the capture cannot establish elapsed times or count losses that the logger did not report. [Interactive example](visual-program.html?example=firmware&lang=en) · [Program graph](../../extension/examples/visual-program/graph.json) · [Current console capture](../../extension/examples/visual-program/console.txt) · [Historical console capture](../../tests/fixtures/visual-program/v1-console.txt)

An installed VSIX in an isolated VS Code profile was used to select `relay`, open the `scale` control flow, locate its C function, open the firmware example in its own editor, step through send and receive values, and resume playback. The first capture exposed overlapping labels on the queue, call, semaphore and mutex edges. We staggered labels in the same column and checked all four edges in the installed build. The 1920×1080 recording shows the mouse movements and includes bilingual captions. [Watch the 20-second walkthrough](../../extension/guides/media/visual-program.gif)

## 0.5.28 concurrent program editing and source review

| Review item | What to check in the designer |
| --- | --- |
| Connect and arrange | Selecting a thread and queue in opposite orders proposes send or receive. Check the operation and API before committing the connection. Move an existing step and its nested branches to another thread, function or conditional block. |
| Accesses and waits | Select an object or access step to see the calling contexts. Remove the queue's sole reachable sender and follow the finding to the waiting receiver. A send in an uncalled function cannot satisfy it. Check branches, other threads and external C against execution evidence. |
| Source review | Open the exported design and compare the current C with the proposed C before applying it. Local edits and changes since review keep the existing source intact. Opening an actual project file selects the step's line when the source matches. |

The walkthrough was recorded in the installed extension at 1920×1080 with the pointer visible and captions in both languages. [Hands-on exercise](../../extension/guides/visual-program.en.md) · [Recording](../../extension/guides/media/program-authoring.gif) · [Design and acceptance](program-designer-details.en.md)

## Other historical requirements

| Area | Delivered and outstanding |
| --- | --- |
| Environment, workspace and build | The workspace discovers local sources, SDKs and modules, with confirmation before saving. It supports west initialization and repair, standalone CMake, manual paths, toolchain selection and job counts. Offline, multi-architecture and multi-image builds have evidence. [Workspace guide](../../extension/guides/west-workspace.en.md) · [Build matrix](adaptive-builds.en.md) |
| Board catalog across versions and isolation of malformed files | Seven official Zephyr 3.x/4.x tags were compared with the official board lists on Ubuntu 24.04 and Windows Server 2022. Explicit targets remain available; the extension distinguishes adjacent checkouts and identifies malformed standard files. Catalog matches do not establish firmware builds for every board. Windows 10 client acceptance remains separate. [Catalog coverage](catalog-coverage.en.md) · [Standards checklist](standard-adaptation.en.md) |
| Module sources, revisions and downloads | Workspace manifests, official online search, personal Git repositories and local directories are supported. Compare manifest revision, local checkout and intended target before individual or batch synchronization. An HC32F4A0 application built with `cmsis_6` and `hal_xhsc`. Inferring all required modules for arbitrary boards, explaining each dependency and obtaining them at the manifest revision lacks end-to-end acceptance. [User guide](../../extension/README.en.md) · [HC32 and other architectures](multi-board-build.en.md) |
| Tool deployment, flashing and probes | The probe list supports detection, directory selection, official downloads and deployment of selected tools. Flash plans use current build artifacts, with image selection for sysbuild. Vendor driver installation, writing a physical board over USB, and downloading the complete SDK still have coverage gaps. [Flashing review](installation-and-flashing.en.md) |
| Bilingual documentation, installation and distribution | The independent extension uses Apache-2.0. Guides and design documents are bilingual, with 1080p pointer-guided animations. All six hosted platform checks passed for 0.5.26. On 2026-11-26, the single public GitHub release and tag were both `v0.5.23`. An exact Marketplace query for the manifest ID returned no entries, so installation via Marketplace search was unconfirmed on that date. Earlier zephyr-ide upstream review belongs to that project's history. [Getting started](../../extension/GETTING_STARTED.en.md) · [0.5.26 CI](https://github.com/FormingSystem/Zephyr-View/actions/runs/45810801260) · [GitHub releases](https://github.com/FormingSystem/Zephyr-View/releases) · [Marketplace identity](../../extension/package.json) |

## Project source and call stack acceptance (0.5.39)

At 650 × 521 the old studio window placed the source pane 1069 pixels below the top after selecting a call. The compact studio now reveals the source line and restores the diagram selection on return. Wide windows retain the adjustable divider. The inline editor shares the VS Code working copy. Analysis follows document versions as the user types. Save requests a file write. [Pointer walkthrough](../../extension/guides/media/program-source-workflow.gif)

A Zephyr application containing both C and out-of-class C++ member definitions exercised two workflows. Static navigation resolved the selected call into its implementation through the current VS Code language service, with an inline choice for multiple matches. The same application ran under GDB on a QEMU Cortex-M4. From a breakpoint in `c_sensor_read`, choosing the `pipeline_run` stack frame opened line 43 of the C++ source in the studio. CMake rebuilt and linked the edited application. [Recorded stack](../../extension/guides/media/studio-call-stack.png) · [VS Code definition lookup](https://code.visualstudio.com/api/references/commands) · [Debug Adapter Protocol](https://microsoft.github.io/debug-adapter-protocol/specification)



## Designer source and cross-file call hierarchy

- The right pane used to leave the graph when editing generated C. Double-click now edits the selected line beside the graph. In the exported fixture we edited a hook at line 6, saved it, and inspected the same file in the native editor. A new design can retain an edited file as a draft and export it with the application.
- Source panes use the active editor foreground, background, font, line-number and selection colors. C/C++ previews and inline editing in the program designer use the language extension's TextMate grammar and the active theme's token rules. The native editor provides semantic highlighting and language tools.
- In a C/C++ fixture with a compilation database, Microsoft C/C++ resolved both directions across translation units. Selecting a call site leaves the tree expanded. A cold index can return no root. The refresh action and the local scope remain available. In the tested clangd setup, incoming calls resolved and the same outgoing query returned no callees.
- The symbol browser separates file-scope data from functions and types. A declaration form shows its target file. Manually edited documents use VS Code's working copy, conflict checks and explicit save.

In the live check, the C++ structure inserted on line 48 and the C enumeration inserted on line 112 both appeared in the symbol list. Choosing a declaration scrolled it into view. Disk contents changed on Save. Switching an open editor between Dark Modern and Light Modern also updated the inline source colors.

[Designer walkthrough](../../extension/guides/media/designer-source.gif) · [Cross-file walkthrough](../../extension/guides/media/studio-project-calls.gif)

[简体中文](visual-development-audit.md) | **English**
