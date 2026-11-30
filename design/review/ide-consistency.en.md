# IDE consistency and Zephyr tool integration review · 0.5.57

[简体中文](ide-consistency.md) | **English**

The review started with 0.5.56 and covered first use, an existing project, reading source in a split editor and recovering from failure. Each check has a visible destination or observable outcome. A working navigation button, a generated command and a tool run provide different kinds of evidence.

## Review checklist

| ID | Issue or behavior reviewed in 0.5.56 | Change in 0.5.57 | Verification |
|---|---|---|---|
| 01 | Sidebar names differed from tab names, and Open configuration workbench led to Build | Use consistent destination names and mark the current page | Open Modules through both entry points. Focus a source file and check that the page indicator clears |
| 02 | Returning to the Zephyr sidebar could replace the current editor with Build | Open Build on first entry with a project. Subsequent reveals only refresh the target | Switch to Explorer and back while reading Modules or Project configuration |
| 03 | Build was highlighted with no board and the build form could report Ready to configure with an unknown project BOARD | Open the scoped board picker directly. Offer manual selection or a configure run to read the project's BOARD. Reflect target state in configure, build and debug actions | Verify Project BOARD unconfirmed in a fresh project and open the picker. Known boards must show their name, and picker requests must stay within their project |
| 04 | Some disabled actions in an empty or restricted workspace gave no recovery path | Offer Open folder or Manage trust in the relevant sidebar, workspace, module or flash context | Inspect the empty window and restricted module and flash pages. Check browsing and explicit authorization separately |
| 05 | Kconfig had a sidebar entry, while reaching Devicetree required the map | Add Devicetree under Configuration and dependencies and use the current target's existing route | Open the hardware catalog for a configured project or its overlay editor when no catalog is available |
| 06 | Prerequisites were collapsed and could describe Build while the recommended action was Configure | Expose the current step's missing inputs and remedies | Compare a fresh project with a configured one and verify the next action, reason and destination |
| 07 | Missing west, manifest or Ninja settings could lead to a generic page | Locate workspace linking or repair. Direct Ninja fixes to tool location, explicit definition or build directory according to the source | Click each relevant remedy. Missing Git or west during initialization must identify the actual tool |
| 08 | Application and build directory labels used CMake terminology for every method. The English method chooser used Chinese text | Show west positional application and `-d`, CMake `-S/-B` and Sysbuild `APP_DIR` where applicable. Localize the chooser | Compare the labels with single-image and Sysbuild command previews |
| 09 | An empty module list, no search match and a missing west workspace were easy to confuse | Show state-specific guidance and link directly to the west association panel | Clear a search and inspect the list. Open the linking workflow from an unassociated project |
| 10 | Flashing generally asked for a build without identifying the prerequisite | Show the relevant recovery action. Read runner configuration, scan devices and write firmware through separate controls | Open Flash in empty, restricted and unprepared projects and verify that navigation does not issue a write |
| 11 | The Kconfig catalog used the main image while interactive targets relied on top-level forwarding, and the write destination was unclear | Show the actual image configuration file. Pass the domain to west or the image build directory to CMake. Link to Build when setup is incomplete | Verify all four west/CMake menuconfig/guiconfig combinations with hello_world and remote images |
| 12 | An empty function search left the previous diagram visible without explanation | Explain which function the canvas still shows and offer Clear search | Enter an unknown name, clear it and check the selected function and keyboard focus |
| 13 | Obsolete call sites could remain navigable after an index error or trust change | Remove stale graph locations, explain the state and recover a surviving selection on the next valid index | Exercise stale, error, restricted and ready states, including source navigation |
| 14 | A malformed design disabled the canvas without a repair action near the error | Open the editable JSON from the diagnostic and remove the diagnostic after correction | Open an invalid design, correct its source and verify the canvas recovers |
| 15 | A UML search could hide the selected template while other results kept the clear button hidden | Keep Clear search next to the input and preserve the selected diagram and destination | Filter and clear in narrow Chinese and wide English layouts, checking the draft |
| 16 | Split editors can make major controls or the keyboard focus hard to find | Recheck navigation wrapping, the configuration dock, Escape focus restoration and the detached window | Exercise visible hit targets, destinations and focus at different viewport sizes |

## Tool verification

The final package passed 12 mouse-driven scenarios in an isolated VS Code installation, covering an empty window, target selection, navigation, recovery and studio searches. Starting without a board or cache, the reviewer opened the picker, applied `native_sim/native/64` and checked both the sidebar and the build page. All 595 JavaScript tests passed. Of the Python tests, 29 passed and two requiring POSIX directory locking or Linux file permissions were skipped on Windows.

- Configured Zephyr's Sysbuild sample for `nrf5340dk/nrf5340/cpuapp` with west, CMake and the ARM SDK. Read the two images from the generated `domains.yaml`. Ran verbose Ninja dry runs through both front ends for both interactive Kconfig targets, then checked the generated scripts and the main image's configuration path. Interactive Kconfig writes the build configuration by default. Persistent application settings belong in configuration fragments. [Zephyr interactive Kconfig interfaces](https://docs.zephyrproject.org/latest/build/kconfig/menuconfig.html)
- Checked build directory, image, runner and execution prerequisites separately. Devicetree overlays are inputs and the generated `zephyr.dts` contains the merged tree. This review did not flash a physical device or edit and save configuration through the terminal or Tk interfaces. [Zephyr builds and runners](https://docs.zephyrproject.org/latest/develop/west/build-flash-debug.html) · [Devicetree inputs and outputs](https://docs.zephyrproject.org/latest/build/dts/howtos.html)

[Review index](README.en.md)

[简体中文](ide-consistency.md) | **English**
