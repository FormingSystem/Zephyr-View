# Getting started with Zephyr View: build your first firmware

[简体中文](GETTING_STARTED.md) | **English**

Start with a supported board and build one working image. Then add a module, change a configuration option or bring in your own hardware. Examples and animations ship with the extension. In an open project, choose **User guide** in the sidebar to return here.

[Update the extension](#update-zephyr-view) · [Set up the environment](#set-up-the-build-environment) · [Download tools](#choose-a-download-or-installation-method) · [Select Python](#select-a-python-interpreter) · [Build your first image](#build-your-first-image)

Select **Zephyr View** in the Activity Bar. Your editor stays open. While the sidebar shows “Reading build target…”, you can switch projects, open the workbench or use **User guide** and **Search Zephyr manual**. Once the target is known, the sidebar enables the available configuration, build and debug actions. Select **Open Build** to detect the build environment and choose the application, board, build method and toolchain. Use **Workspace** for host tools and west, **Project configuration** for Kconfig and devicetree, and **Modules** for dependencies. These pages share one editor tab. In an empty window, select **Open folder…** in the sidebar.

When a page takes time to load, look below the toolbar for the current step, such as “Finding target compilers”. If loading fails, choose **Retry**. A hidden workbench waits until it is visible to refresh the environment. You can still start a build directly from the sidebar. The workbench remembers where you were reading in **Build** and **Workspace**. After changing the application, board, build directory or build method, return to the previous target to resume reading its expanded sections.

![Build form opened from the sidebar](guides/media/workbench-native-build-zh.png)

## Update Zephyr View

1. Press `F1` and run **Zephyr View: Check for Updates on GitHub**. For a first installation or an older version without the command, expand **Assets** on [GitHub Releases](https://github.com/FormingSystem/Zephyr-View/releases). Download the Windows, Linux or macOS `.vsix` for the system running the extension. Choose **Extensions → … → Install from VSIX…** and select it. You can install over an existing version.
2. Check the current version, new version, platform and **Stable** or **Preview** label in the notification. Choose **Release Notes** to review changes. When ready, choose **Download and Install**. Run the command again if you dismissed the notification.
3. VS Code installs the package after SHA-256 verification. Save your work and choose **Reload Window**. Running the check again later brings back the reload prompt.

The `zephyrWorkbench.checkGitHubUpdates` setting is off by default. Enable it to check GitHub Releases once a day, including previews. Installation and window reload each require confirmation. Background network errors stay silent. Run a manual check to see feedback.

If the notification says no verified package is available yet, one of the three platform packages may be missing or the release checks may still need to pass. Try again later. If a download fails, check the connection and target platform, then download the matching VSIX manually from the release page. Updating the extension leaves the project SDK and Python installation unchanged.

## Make a writable copy

Press `F1` in VS Code and run **Zephyr View: Copy Tutorial Examples…**. Choose a writable directory, then select **Open examples in a new window**. The new `zephyr-view-examples` folder contains the following exercises.

- `onboarding/app` is the application. `onboarding/modules/greeting` is a separate library you can integrate into it.
- `hardware-port` is a complete out-of-tree hardware package that exports a teaching board and a Cortex-M3 teaching SoC.
- `visual-program` contains an editable example graph and its QEMU console recording. Select **Play firmware example** in the designer to follow the values alongside the program.

## Choose a task

| What you want to do | Where to go | How to check the result |
| --- | --- | --- |
| Design a program and trace its messages | Programming Studio → New program design…, then Play firmware example in the design | Step through sends, receives and function returns. Try **New design → Enums and bit flags** for custom types, or open **Live C source diagram** in a hand-written C file. [Walkthrough and animation](guides/visual-program.en.md) |
| Build two threads and follow a value | Programming Studio → Concurrency → Open full concurrency report → Program draft, then Source analysis and Paused stack | Follow the queue receive call to `value = 42` in the debugger. [Thread tutorial](guides/threads.en.md) |
| Initialize, open or repair a west workspace | Workspace → west workspace | The expected workspace root and manifest file appear. [Workspace walkthrough and animation](guides/west-workspace.en.md) |
| Build with existing sources and an SDK, or choose another compiler | Review tools in Workspace, then select a build method and target compiler on Build | `CMakeCache.txt` shows the actual `CMAKE_C_COMPILER`. [Compiler example and animation](guides/cmake-integration.en.md) |
| Add a local library and decide whether its sources compile | Modules → Select directory, then edit Kconfig under Project configuration | When enabled, `greeting.c` appears in the compile commands and the output changes in the emulator. [Local module and build options exercise](guides/cmake-integration.en.md) |
| Discover your own board and SoC in the target picker | Add the hardware package in Modules, then choose the target on Build | The list contains `view_lab/view_m3`. The generated DTS describes that board. [Board and SoC porting example and animation](guides/hardware-port.en.md) |

## Search the Zephyr manual

Choose **Search Zephyr manual** in the sidebar or **Search Zephyr Manual** in the Command Palette. In a C/C++ editor, you can also select `k_mutex_lock`, right-click and choose **Search Zephyr Manual**. Try searching for `mutex` or `UML` and filter by **Zephyr docs**, **API** or **User guide**.

- **Choose a source**
  - [Where can I browse without a keyword?](#browse-by-topic)
  - [When can I call an API?](#check-api-declarations)
  - [Is a setting active in this build?](#check-build-settings)
  - [Which examples use two APIs together?](#find-code-examples)
- **Narrow a search**
  - [How do I limit results to one file?](#filter-search-results)
  - [How do I find matches on specific lines or in code?](#locate-matches-in-a-section)
  - [How do I read a table by row, column or byte range?](#search-tables-by-column)
- **Continue reading**
  - [How do I switch between two articles?](#compare-articles-in-a-directory)
  - [How do I open source files and view diagrams?](#follow-links-and-view-images)
  - [How do I return to a section I read?](#saved-sections-and-history)
  - [Why are local documents missing?](#check-index-coverage)

### Browse by topic

When you first open the manual without selecting a term, it shows a directory. Under **Browse by topic**, click a name or the empty space on its row to start reading. The arrow expands subtopics. Click a document count to read an article or a header count to inspect APIs. A dash means that source has no files. If a topic has only headers, its name opens the APIs. In narrow windows, expand **Browse by topic** first.

- **Guides** groups tasks by getting started, project setup and builds, and design and debugging. Try [Look up code in the manual](guides/manual-lookup.en.md) to check a mutex return value and a serial setting in your build. If a build fails, use the symptom table in [Troubleshoot a build](guides/build-troubleshooting.en.md) to choose a check.
- **Zephyr docs** lists local articles by topic. For example, select **Kernel and threads → Synchronization** and open a file. In narrow windows, use the dropdowns. A topic with only one subtopic goes straight to its files. Previews use the original text. Pages that contain only links may have no preview.
- **API reference** groups headers by the same topics and shows API counts. Open a header to browse its contents or select a function or macro below it to jump to the declaration.

Select the count with an arrow beside a document or header to expand its contents. Filter by section title or API name, or enter `#12` to find the twelfth entry in the file. Select a match to open the section or declaration. Going back restores the expanded list and its filter.

Expand **Kernel and threads** and choose **Memory**. In the table, select **Variable frame lengths** to read about heaps. Click the API name or the space beside it in the same row to inspect `k_heap_alloc`. Use **Article** to switch documents and **Section** to move within one. The back arrow returns you to the table.

Type to filter the selected topic. Counts beside sources and topics show matching files. Each file counts once. If the topic has no matches, select a suggested topic to keep searching with the same query. **Back to topics** restores your list. **Search all** keeps the query and searches across sources. Press `Esc` to clear the query, then the subtopic, then the topic.

The manual follows the VS Code display language. When your project has paired documents under `doc/zh/build` and `doc/en/build`, or files such as `locks.zh-CN.md` and `locks.en.md`, the reader prefers the matching edition. In Chinese, bundled translations are also available offline. A reference translation may differ from your checkout. If a translation is missing, choose **Open file** to check the project source.

### Check API declarations

An API preview shows the declaration separately from the parameters and return values in its Doxygen comment. Unsupported or truncated comments appear as plain text. Follow a linked API name in the preview to look it up.

**Call conditions and return values**

To find APIs tagged for interrupt handlers, search for `k_sem` and choose **ISR tag**. Results include only indexed APIs with an explicit `@isr_ok` or `\isr_ok` tag in their documentation. The preview highlights notes and warnings that mention interrupts. Select the line number beside the tag to open the header and check conditions such as timeout requirements. If no tags match, switch to **API** to read the declarations and comments.

Press `/` to focus search. Type `k_mutex_lock -EBUSY` or `-EBUSY k_mutex_lock` and press Enter to read the API in the manual. `-EBUSY` means another thread holds the mutex and the caller chose not to wait. `-EAGAIN` means the wait timed out.

To find other APIs that return the same code, select `-EBUSY` in the return values or search for `-EBUSY` and choose **Error codes**. This list uses explicit `@retval`, `@return` and `@returns` annotations. Choose **Open file** to check the tag in the header or **All** to find mentions in prose and examples.

See [Check interrupt restrictions](guides/manual-lookup.en.md#check-interrupt-restrictions) to compare the rules for `k_mutex_lock` and `k_sem_take` with `K_NO_WAIT`.

**Related types and APIs**

To find APIs that use `struct k_mutex`, select `k_mutex` under **APIs by type** in an API preview. To find calls that involve waiting, search for `k_mutex wait` and choose **Type uses**. Choose **Open file** to select the type name in the header declaration. The index matches complete names in signatures, including `struct`, `enum` and `union` tags and names ending in `_t`. Searching for `k_mutex` skips `k_mutex_info`. Type aliases are not expanded.

To see which API comments mention a given function, enter its full, case-sensitive name, such as `k_work_submit_to_queue`. Choose **API references** or **Referenced by** in the preview. Add a file name or keyword to narrow the results, for example `k_work_submit_to_queue i3c`. Each API appears once. Choose **Open file** to locate the first explicit reference in its comment (`@ref`, `@see` or `@sa`, including the backslash forms). For call sites in code, see **Callers** in Project panorama.

If a documented group in the same header has at least two indexed APIs, choose **API group** beside a declaration. Browse in declaration order or type to search just that group. For example, search for `unlock` in the mutex group to find the release operation. Press `Esc` to clear the query. With the box empty, press `Esc` to return to the previous results.

### Check build settings

In `prj.conf`, `.config` or `*_defconfig`, right-click a line such as `CONFIG_SERIAL=y` or `# CONFIG_SERIAL is not set` and choose **Search Zephyr Manual**. The lookup uses only the setting name. In Kconfig, right-click a `config` or `menuconfig` declaration, or a symbol such as `SERIAL` in `depends on SERIAL`. The manual adds the `CONFIG_` prefix.

Even when VS Code associates `.config` with C or C++, looking up a configuration line uses only the setting name.

Search for `CONFIG_SERIAL` on its own or select a linked `CONFIG_*` name in a document preview. **Current build** shows the last generated value in the selected target’s matching `zephyr/.config`. Select the line number to open that line. Sysbuild uses the main image. The manual reads only the generated file. It skips draft edits and command-line `-D` flags.

A value of `n` means **Disabled**. **Not listed in this build** means the file has no entry for that setting. If you see **No matching build configuration**, check the application and board, then run **Configure**.

If a preview mentions both `CONFIG_SERIAL` and `CONFIG_UART_CONSOLE`, choose **Section settings** to check them together. For a shortened preview, choose **Excerpt settings**. Opening the list reads the build values. Each setting appears once, in order of first mention, with its enabled or disabled state, numeric value or **Not listed** status. Strings show **Set** and sensitive entries show **Value hidden**. Select a name to look it up or a line number to open the generated `.config`. Press `Esc` in the list to close it. Going back to an expanded list reads the values again.

To find which APIs depend on an option, search for its full name, such as `CONFIG_SCHED_DEADLINE`. If there are matches, choose **Dependent APIs** to see the APIs that explicitly list the option in `@kconfig_dep`. You can also select an option under **Declared dependencies** in an API preview to check its current build value and related APIs. Select the line number beside the option to open the annotation in the header. If no annotations match, choose **All** to search the text.

### Find code examples

To compare `K_FOREVER` and `K_MSEC(100)`, choose **Find examples** beside `k_mutex_lock`. **Open file** reveals the match. **← Back** restores the declaration.

Or choose **Examples**. All terms must occur in one complete block. Full indexed API names and `CONFIG_*` match whole identifiers, even in comments. Try **All** for oversized, unclosed or unsupported blocks.

Open the second `k_mutex_lock` example. **Show context** outlines the block within the surrounding text. In long sections, you see an excerpt around the block. Use the arrows to move within it. **Example only** hides the context without losing your place.

**Combine filters**

Search for `k_mutex_lock`. In **Examples → Find in results**, select `K_FOREVER` to require both names. Up to five suggestions show block counts. Enter `@k_mutex_unlock` for an exact, case-sensitive API, macro or `CONFIG_*` name. **×** restores the original list at the same example.

Use **+** to combine names. Counts reflect all terms. Click **Show only … results** to apply. Combine files and names with `zms @K_FOREVER @k_mutex_unlock`. Type part of the last name for suggestions.

Choose **Edit filter**. Remove a term with **×**, apply below or press `Esc` to cancel. Rows show each block’s first matching line.

A matching result keeps its position, expanded context and open declaration. Otherwise the first matching result opens.

**Inspect declarations**

If **API · 2** appears, compare `k_mutex_lock` and `K_FOREVER` in the dropdown. The count covers distinct, case-sensitive indexed API and macro names, including comments. Cycle through declarations with **1 / 2 ›**. Select a header and line for details, then **Back**.

Select a name with a dotted underline such as `K_FOREVER` or `k_mutex_lock` in code to switch declarations. All occurrences are highlighted. Press `Esc` to close.

Select one occurrence, then **Find in example** below its declaration. A border marks your selection. Step with `↑` and `↓` or click the counter to reveal it. **Back to declaration** or `Esc` restores the declaration and reading position.

Choose `K_FOREVER` in a `k_mutex_lock` example, then **Filter by API**. Confirm `@K_FOREVER` and repeat for more names, or press `Esc` to cancel. **Find all examples** widens the search. **Back** restores the filters and declaration.

**Copy the code**

Search **Examples** for `west spdx` to find indented RST code in steps and notes. Use **Show context** for prerequisites. **Copy example** omits captions. **Open file** keeps the original line and column.

For `k_mutex_lock` or `CONFIG_SERIAL`, **Examples** counts complete blocks once, even with repeated calls. Fenced blocks in Markdown lists and quotes are searchable. Copying removes list indentation and quote markers but preserves `>` in code. Source columns stay accurate.

**Copy example** preserves internal indentation. For incomplete or ambiguous blocks, open the source.
### Filter search results

When space allows, the manual shows results on the left and a preview on the right. In narrow or short panes the preview opens below the selected result. Press `↓` in the search box to enter the list, then use `↑` and `↓` to preview results. Choose **Open file** or press `Enter` on an expanded result to open the matching line beside the manual. Pressing `Enter` in the search box opens the first result on the page.

Use **‹** and **›** below the search field to step through results across pages. Click the count to locate the current item. With focus on these controls, use `←` or `→` to step and `Home` or `End` to jump to either end. Examples keep the same context mode as you browse. **Back** still returns directly to your previous search.

When a search returns more than 40 results, drag the slider below the list to preview the range on each page. Release it to load just the destination page and focus its first result. Press `Esc` during a drag to restore the original range.

**Limit the file or result set**

To explore related sections after finding `k_mutex_lock`, choose **Contents** in a document preview or **Header APIs** in an API preview. These buttons appear for files with multiple indexed entries. Sections or declarations appear in source order. Type to search just that file. For multiword searches, sections containing the full phrase come first. Header declarations stay in source order. Press `Esc` to clear the filter, or choose **Back to results** to restore the original category, page and match. With focus on a result heading, use `↑` and `↓` to move across pages.

Choose **Find in results** beside the result count to filter the current category by title and file path. For example, search for `k_` under API, then enter `kernel.h k_mutex`. Enter `#401` to find item 401 in the original results. Select a result to jump across pages without changing the query or category. Press `Esc` to cancel.

To distinguish identically named sections, open **Find in results** and filter by parent heading and section title together. For example, enter `Receiver API` to find “API” under “Receiver”. The list keeps the original result numbers. In a narrow pane, hover over the parent heading to see the full path.

To read the matching entries in order, click **Show only 5 results** below the list. The number varies with the filter. Previous, next and paging now stay within this set. Click **×** beside the filter to return to the same entry in the original list.

If filtering hides the item you’re reading, choose **Show current item** to see it temporarily. Choose **Back to results** or press `Esc` to restore the filter, page and scroll position. This also works in the list of matches within a section. Reopening the list during the same search reuses recently visited pages.

For lists of more than 12 results or section matches, drag the slider to preview the range. Release it to jump straight to that page. Choose **↩** to return to the item you are reading. The button disappears if the filter excludes that item. With a row focused, use `Page Up` and `Page Down` to turn pages or `↑` and `↓` to move one row at a time across pages.

### Locate matches in a section

Use **Expand section** for Markdown and RST excerpts. **Collapse section** keeps the match. Above 65,536 characters, choose **Open file**.

Long sections shown in full have a progress ring. Click **↑** inside it to return to the section start and keep your search and topic.

In the preview, step through matches with `↑` and `↓`. Click the count to locate the current match. With these controls focused, press `Home` or `End` to go to either end. **Open file** selects the text. API results open the declaration.

`F3` and `Shift+F3` cycle through filtered matches and keep expanded examples in context. Move focus from inputs, dropdowns or dialogs back to the text first.

For multiple matches, click the list icon beside the arrows for **Matches in this section**. Pages show up to 12 excerpts with line and column numbers. Click one or use `↑`, `↓` and `Enter` to jump. The section stays expanded. Press `Esc` to close.

**Filter by source location**

Filter all pages by words on the same source line. Lines and columns start at 1. A match qualifies if it starts within the range, including either endpoint. Clear the filter to see all matches. While old rows are dimmed, wait for new results or press `Enter` to open the first new match.

| Filter | Matches in this section |
| --- | --- |
| `L98` | Line 98. |
| `L98:41 FIFO` | Column 41 on line 98 if the line contains `FIFO`. |
| `L20-40 FIFO` | Lines containing `FIFO` between lines 20 and 40. |
| `L7:5-18` | Columns 5 through 18 on line 7. |
| `L7:5-L9:12` | From column 5 on line 7 through column 12 on line 9. |

Select **×** next to `FIFO` to keep the range and try another word. Select a line number such as `L7` beside the filter to see only that line. Select it again to remove the line filter and keep your keywords.

For matches inside and outside copyable blocks, choose **In examples** (`@example`) or **Outside examples** (`@outside`). Counts track your terms and range. Select the same button again, even at zero, to remove only that restriction.

If 3 of 12 matches share a line with `FIFO`, enter `FIFO` and click **Show only 3 matches**. Navigate with `↑`, `↓`, `Home` or `End`. Your match stays selected if included. Otherwise you start at the first. Reopen the list to edit, press `Esc` to cancel or click **×** to restore all matches at the same position.

**Select a highlight**

Click a highlight in Markdown headings, paragraphs, lists, quotes or inline code. Use `F3` to continue or **Open file** to see its line and column. Links keep their destinations. With multiple matches, long headings scroll and controls stay visible.

In indented and quoted code, the preview highlights the original line. For hidden markup such as link targets, it shows a source excerpt.

In Zephyr RST, click highlights in headings, paragraphs, lists and inline code. Try the italic `mutex` in its definition. **Open file** selects the word inside the markup. Hidden markup shows its original text. API links and examples retain their actions.
### Search tables by column

For terms inside and outside Markdown tables, select **Matches in this section → In tables**. Try `@table RX` for rows containing `RX`. Select a match to highlight its cell and heading. Narrow panes show headings above cells.

Use buttons for two to four columns or the dropdown for more. Counts follow your keywords and source range. Columns without matches are dimmed. Only filtered matches stay highlighted. Click one to update the line, heading and count. Links still open.

Select **Only column 2** on a data match. The number follows the cell. `F3` searches down the column. **Column 2 ×** restores all columns and keeps your terms and place. **Open file** reveals the match.

Use `@col:2 RX` for column 2 in rows containing `RX`. Columns start at 1 from the left. Headers and separators are excluded. Different headings for the same column show just the number. **All columns** keeps other terms.

If column order varies, search for `bus` in Markdown or RST. In **Matches in this section**, use `USB Receive` for matches under `Receive` in rows containing `USB`.

**Markdown tables**

Long table previews keep headings and show the visible row range. Narrow panes label each cell. **Open file** reveals the source line and column.

For repeated values, **Matches in this section** shows text from a neighboring cell, such as a device name. Use the heading to distinguish columns in the same row.

`<br>` and `<br />` break lines in cells. Inline code and escapes stay literal.

**RST tables**

Search `sys_clock_idle_enter` in **Timer Drivers**. Select its `list-table` match under `something pending`, then **Open file**. Long tables repeat headings. You can copy cell code. Unsupported directives stay literal.

In **Network Shell**, `CONFIG_NET_DHCPV4_SERVER` shows `net dhcpv4` and its prerequisites. Narrow panes show a card for each row. Wide panes show a table. Inline `csv-table` accepts commas, quotes and line breaks. **Open file** reveals the setting. Tables referencing a file or URL show the original directive.

Find `Ctrl+` in **Meta Keys Feature** in the Shell manual. Filter by `cursor` for actions spanning lines in one row. Select `Ctrl+b`, then **Open file** to locate the shortcut. `L702` checks the match line only.

Find `foo` in West’s **Built-in Configuration Options**. Use **In examples** or `@table @example manifest.project-filter` for snippets in that row. Click Markdown or RST code highlights to locate matches. API links open declarations.

For `+` and `|` grids, search `command` in **Shell command line execute request** in `smp_group_9.rst`. Use `arguments @col:2` for descriptions and optional arguments. **Open file** finds words across wrapped cells. For shared labels, try `nrf5340dk @col:6` in **Hardware support hierarchy** in `board_porting.rst` to find `cpuapp` and `cpunet`. Narrow permission tables omit empty cells. Unrecognized grids keep their source.

**Byte ranges**

In SMP packets or ZMS layouts, selecting a match highlights all bytes of the field. `@col` uses its starting column. Narrow splits show ranges, such as bytes 8–11 for `offset` in the 32-bit ID format. Widen the reader or select a header match to see each byte number.

### Compare articles in a directory

Search the current Zephyr manual for `synchronization/mutexes.rst` and open **Scheduling, Interrupts, and Synchronization**. Select **Mutexes** to read the chapter, then **←** to return to the link. Relative paths distinguish chapters with the same title.

Chapter navigation is available for directories with 2 to 128 entries. A filter appears above directories with more than 12 entries. Ordered and unordered Markdown lists work when each leaf item links to one local chapter. Lists with additional commentary keep their original formatting.

For CMake variables, search for `variable/*` and open **Variables**. A directory with more than 12 links offers **Filter titles or paths**. Enter `board revision`, choose **BOARD_REVISION**, then use **←** to return to the filtered list. Press `Esc` in the field to clear the directory filter and keep the manual query.

To compare two variables, open **BOARD_REVISION** and select **Previous** to read **ACTIVE_BOARD_REVISION**. The **Contents** controls follow the filtered list. Press **←** in the search bar once to return to the last link you read. With focus on either chapter button, use the left and right arrow keys to switch chapters.

To compare two chapters from the same directory, select **⇄ #number** to switch to the last one you read. Select it again to switch back. Hover to see the title. The reader remembers the section and reading position for up to eight recent directory entries. At the same pane width it reserves space for illustrations while they load. Updating the documents or rebuilding the index clears these positions.

**Jump within grouped contents**

A group name can have a nested list beneath it. If two chapters are called `Setup`, enter `USB Setup` above the directory to narrow the list. When you open a chapter, **Contents** lists only the matches and shows their group paths, such as `Drivers › USB`. Going back restores the filter and focuses the last link you read.

In grouped directories with more than 12 chapters, use the group selector above the list. Choose `Drivers` to include its SPI and USB chapters, or `Drivers › USB` to search just that branch. The number beside a group is its total chapter count. In the filter box, press `Esc` to clear the text and again to restore all groups.

To jump directly between chapters, select the number in **Contents**. Enter part of a title or path, or type `#3` to find the third entry in the filtered list. The current chapter is highlighted. Press `Esc` to dismiss the list without losing your place.

A table of contents with `:glob:` expands `*` and `directory/*` to direct children with unique destinations in the current index. Hidden directives, oversized lists and unresolved patterns retain their source text.

### Follow links and view images

In Markdown and reStructuredText documents, parent sections appear above the preview title. Select a parent to open that section in the file’s contents. Choose **Back** or press `Alt+←` to restore your match, section filter and expanded preview.

Click a link to an indexed Markdown chapter to read it in the manual. For example, search for “Thread tutorial”, click **Thread tutorial** in the Getting Started table, then choose **Back to results** to return to your match. Hold `Ctrl` or `⌘` while clicking to open a separate preview in the editor. Unindexed documents and external links still open as before.

A Markdown link such as `threads/index.rst#thread_states` looks for a label before a heading in that RST file. The same label in another file does not affect the jump. If the target file contains duplicate labels, the manual keeps your place.

Follow RST chapter links inside the manual. For example, click `ready state` under Scheduling to read the definition under Thread States. The reader links only unambiguous `:ref:` headings and `:doc:` documents in the current index. The header includes the parent folder for `index.rst`. Use **Previous view** to retrace your steps and **Back to results** to restore the highlighted match.

**Open local source files**

In a trusted workspace, select a Zephyr `:zephyr_file:` reference to open the source in the current checkout or reveal a directory in Explorer. For example, search for `timer` in Contributor Expectations. Select **kernel timer** to open `kernel/timer.c` or **Kernel timer tests** to find the test directory. Hover to check the path. Indexed chapters still open in the reader.

Local source links in Markdown and RST can use `#L12` to jump to a line or `#L12-L18` to select a range, including the last line. The reader warns you if the file is missing or the line numbers are out of range.

**Enlarge diagrams and read notices**

In a trusted workspace, scroll to Thread States to see the state diagram. Click the illustration to switch between **Actual size** and **Fit window**. Press `Esc` or choose **Close** to resume reading. The reader loads local Markdown and RST illustrations under `doc/` as they come into view. It supports SVG, PNG, JPEG, GIF and WebP up to 4 MiB per file. Remote images appear as alternative text.

Search for `Preemptive Time Slicing` and open the first scheduling diagram. Use the arrows above the image or the left and right arrow keys to browse local illustrations in the current preview. In a narrow split, choose **Actual size** and drag the image to follow the timeline. Closing the viewer returns you to the image you opened.

The reader uses theme colors for Zephyr RST notices and Markdown alerts beginning with a line such as `> [!NOTE]` or `> [!WARNING]`. You can copy code examples inside a notice. **Open file** takes you to the current match.

### Saved sections and history

Select **☆** next to **Open file** to save the current section or API. In **Browse by topic**, select **★ Saved** to show or hide the list. Filter by source, title or path. Select an entry to reopen it or **×** to remove it. Each workspace keeps up to 80 entries per checkout and display language. If a heading has changed or its path matches multiple sections, search again.

Choose **← Back** or **→ Forward**, or press `Alt+←` or `Alt+→`, to restore a query, category and reading position. The manual keeps up to 24 steps, including lookups from the editor, concurrency diagram and preview links. Typing a query counts as one step.

When at least two other visits are available, click the clock beside the search field to open **Reading history**. Filter by query, title, path or line number. Separate terms with spaces. For example, try `mutexes.rst L146` to find a line you visited. Click a visit or press `Enter` for the first match. Press `Esc` to close the list. Skipped visits remain available through Back and Forward. Switching indexes clears the history.

Use the parent section and result number to tell identical headings apart. Enter `Receiver #2` to find a visit under “Receiver” that ranked second at the time. The exact rank `#2` excludes result 20. With a visit focused, press `Home` or `End` to reach the first or last match.

### Check index coverage

When you open the manual, Zephyr View indexes `.rst` and `.md` files under `doc/` in the selected local Zephyr checkout and selected documented API declarations under `include/zephyr/`. This includes build documentation in `doc/build/`. It skips other `build` directories, `releases` and `images`. Without a valid local checkout or in an untrusted workspace, search covers only the bundled user guide.

First, [check the source tree](guides/manual-lookup.en.md#check-the-source-tree) at the top of the manual. Verify that the path matches the Zephyr checkout used by your application. Choose **Reindex** after external edits.

When you save an indexed document or header in VS Code, the manual normally rereads just that file. With directory junctions or symlinks, saves through another path to the same checkout also work. Saving the active image’s `.config` through an alias refreshes the displayed settings.

Switching checkouts, saving a new eligible file or exceeding an indexing limit triggers a rebuild. As you type or return to a recent page, the manual reuses prefix matches and cached pages when possible. Closing the manual tab releases the cached index.

## Set up the build environment

In a trusted project, select the application and build method on **Build**, then open **Workspace → Environment setup**. Recommendations depend on whether you use west or direct CMake and on your selected target.

| What you want to do | Where to start | What happens |
| --- | --- | --- |
| Prepare a new computer | **Quick setup…** | Review the list and choose **Start setup**. The extension checks again after each step and rechecks Python and dependencies after acquiring the checkout. |
| Add specific components or use offline packages | **Choose components…** | Select the items you need. Use the package manager’s default locations or choose existing programs, destinations or local installers individually. |
| Use installed tools | **Host tools → Tool search directories…** | Add a directory containing executables. Choose **Detect again** and check the path and source on each row. To select one file directly, choose **Configure**. |
| Use tools from another SDK | **Host tools → From SDK…** | Choose the current SDK, an existing directory or a local full release bundle, then select tools. The extension saves your selection once all selected tools pass verification. The project’s target toolchain stays unchanged. |

Quick setup shows the current step. Respond to prompts for destinations, versions or system permissions. Cancelling stops subsequent steps. A running installer may finish, and installed components stay in place. If you see “Still to set up”, check the first item and the task terminal, then choose **Detect again**.

### Choose a download or installation method

- **Download…** asks where to save a local file. Keep the file extension and choose a new filename. After SHA-256 verification, choose **Show in folder**. If Windows has no detected WinGet installation, choose **Download WinGet…** and then **Open installer** after verification. Return to Workspace after installing and choose **Detect again**.
- **Install…** lists the methods available on this host. Choose **Download, verify and install…** when available for the package. Package managers may use the network, change `PATH` or request administrator access. On macOS, follow the instructions inside a mounted DMG.
- **Official source** opens the publisher’s website in your browser. If the row has no matching download button, you can obtain another version there and use **Configure** to select the installed program.

The table lists direct downloads in this extension release. Hover over **Download…** to check the version and filename. Package manager versions depend on your configured repositories.

| Host | Direct downloads | Package manager or local installer |
| --- | --- | --- |
| Windows x64 and Arm64 | WinGet 1.30.320, CMake 4.5.1, Ninja 1.13.2, Git 2.56.1.2, 7-Zip 26.06, Python 3.12.10 / 3.13.17 / 3.14.11 | WinGet, MSI, EXE |
| Windows x64 only | Also dtc 1.6.1, gperf 3.1 and wget 1.25.0 | WinGet, MSI, EXE |
| Linux x64 and Arm64 | CMake 3.31.10, Ninja 1.13.2 | APT / DEB or DNF / RPM on supported distributions |
| macOS Intel and Apple Silicon | CMake 3.31.10, Ninja 1.13.2, Python 3.12.10 / 3.13.17 / 3.14.11 | Homebrew, PKG, DMG |

**Reuse a download** by saving, for example, the Ninja ZIP on a connected computer. Transfer it to an offline computer with the same OS and architecture. On the Ninja row, choose **Install… → Open a local installer** and select the ZIP. Supported ZIP and `.tar.gz` archives and the portable Windows `wget.exe` must match the SHA-256 recorded in this extension for that platform, tool and version. If you already have a different version installed, use **Configure** to select its executable.

### Select a Python interpreter

Open **Python environment**. Check the minimum version required by the active Zephyr checkout and the interpreter path. When several compatible versions are available, use the paths in **Choose interpreter** to distinguish them. You can also use **Browse…** to select a file. On Windows and macOS, the Python download list filters out versions below the minimum. On Linux, use your distribution’s package manager or select a local interpreter. Check again after switching checkouts.

Choose **Install…** on the west or **Zephyr build dependencies** row. Use the configured pip index online or a local wheel directory matching your interpreter and host platform offline. Check which virtual environment will be created or reused. After installation, confirm that Python and west point to the intended environment.

### Check tool sources

An explicit file selection takes priority. If the path breaks, select the file again or choose **Inherit**. Automatic discovery checks the project `.venv` first for Python and west, then tool search directories, the host environment and platform installation locations. Windows also checks the updated system and user `PATH` and registered installation locations. For example, if 7-Zip is installed on another drive, check that the detected path points to `7z.exe`.

Under **Source and toolchain**, `ZEPHYR_SDK_INSTALL_DIR` points to the project SDK. For missing host tools, the extension checks the native programs included in that SDK. Some Windows bundles include wget and OpenOCD but lack 7-Zip. When both the host and the SDK provide a tool, choose **Use SDK version…** to switch. Automatic debugging checks the QEMU path recorded by the current build first.

Finally, under **Build environment**, compare current values with the previous configuration in `CMakeCache.txt`. After checking the program paths, configure and build to confirm the application and board match. For errors, start with the first message using [Troubleshoot build and configuration issues](guides/build-troubleshooting.en.md).

## Build your first image

1. Open **Zephyr View → Workspace → Environment setup** and check the project’s Zephyr checkout, SDK and Python. If anything is missing, [set up the build environment](#set-up-the-build-environment) first.
2. Select **west** or **CMake** on the **Build** form. In the **Application** row, choose **Browse…** to select `onboarding/app`, or **Search…** to pick a discovered application. Use the directory to distinguish applications with the same name.
3. Under **Board and CPU → Select target**, type `mps2/an386` and select the matching result. **Current** marks the active target. To find a target on a multicore board, enter separate terms such as `nrf5340dk cpunet`, then check the revision and qualifiers in the result. You can also navigate with the arrow keys and press Enter to select. If your project uses an unlisted board alias, enter the full name and choose **Use this BOARD**.
4. Choose a fresh **Build directory**, such as `build/first`. Check the executable under **Target compiler**. **Automatic** leaves the choice to the project or Zephyr. To use a specific GNU or LLVM toolchain, select its compiler and choose **Apply**. For the local modules needed with standalone CMake, see the [offline example](guides/cmake-integration.en.md).
5. Choose **Configure**, then **Build** after configuration succeeds. If a prerequisite is missing, follow the prompt on the page and retry. After a successful build, expand **Build outputs** to inspect the board and architecture in `zephyr/.config` and the hardware in `zephyr/zephyr.dts`. The firmware is `zephyr/zephyr.elf`. To see serial output, run the example with QEMU as shown in the compiler guide.

When switching boards or toolchains, select the new target on the same page and choose a fresh build directory before configuring. Expand **Build options** to enable multi-image Sysbuild or adjust parallel build jobs on the host. You can leave parallel jobs on **Automatic** for your first build.

![Search for a board on Build and select a SoC-qualified target](media/guide/board-picker.gif)

### Choose configuration files and their merge order

Expand **Devicetree and application configuration** to check the detected files. To override them, select **Choose from list…** in the corresponding row and search by filename or path beneath the field. Choose one board DTS. You can select several application Kconfig fragments or devicetree overlays. Use the arrows under **Merge order** to arrange them, for example with `prj.conf` before `profiles/debug.conf`. Choose **Merge order…** to revisit an existing sequence.

Choose **Apply** to save the build inputs for this target. The next configure reads them in the displayed order. **Cancel** discards the selection. Use **Browse…** to pick a file outside the scan roots with the system file picker, or **Use project settings** to restore automatic selection. These controls select the files passed to Zephyr and preserve their contents.

![Choose two Kconfig fragments with the same filename, reorder them and apply](media/guide/build-input-files.gif)

## Start debugging from Build

If your project has multiple debug setups, choose one under **Launch configuration** beside **Debug** on the build page. The **Current target** sidebar uses the same selection. Start with **Debug** on the build page, or use the sidebar when you have a source file open. If the project has one configuration, select **Debug** to start it.

With no launch configuration, select **Auto debug**. For a built `mps2/an386` application, the built-in debugger reads the build's ELF and ARM GDB, starts QEMU and runs to `main`. Select **Stop Debugging** at any point during execution. For the HC32F4A0 board, the extension checks the firmware using the board runner and SWD probe, then attaches through Cortex-Debug. Use the serial port to read firmware output. If an artifact or tool is missing, the message identifies what to fix. [Standalone debugging and terminal commands](guides/gdb-debugger.en.md)

The UYUP-RPI-A uses its onboard CMSIS-DAP probe. With multiple boards connected, set `zephyrWorkbench.debugSerialPort` in the current project to its onboard serial port, such as `COM6`, or set `zephyrWorkbench.debugProbe` to `cmsisdap:<USB serial number>`. The extension checks the probe identity on reconnection.

## Change an option and check the firmware

Open **Project configuration** and expand **Kconfig**. In a project with the greeting module included, search for `ONBOARDING_GREETING`, double-click the symbol, enable it and stage the change. Review the diff, then save a copy or write to the selected application configuration file. If you save a separate fragment, include it on Build or set `EXTRA_CONF_FILE` as shown in the guide.

Configure and build again. The generated `zephyr/.config` should contain `CONFIG_ONBOARDING_GREETING=y`. If the symbol is missing, check for the module in `zephyr_modules.txt`, then verify the active application, board and Kconfig dependencies. To explore drivers and peripherals, expand **Devicetree** on the same map, select a node and edit an overlay draft. After saving and configuring, verify it in `zephyr/zephyr.dts`. Zephyr selects the base DTS when you select a board.

Select **Kconfig** or **Devicetree overlays** at the bottom of the canvas to open the editor. **Drafts** shows the changes to the selected file. Drag the upper edge of the panel to resize it, or Tab to the divider and use the Up and Down arrows. Enter restores automatic sizing. Press Esc inside the panel to close it and return to its button. **Configure in new window** lets you move the same map to a second monitor.

![Expand a configuration branch, locate a property and edit a draft](media/guide/configuration-map.gif)

[Full extension manual online](https://github.com/FormingSystem/Zephyr-View/blob/main/extension/README.en.md) · [Zephyr Getting Started Guide](https://docs.zephyrproject.org/latest/develop/getting_started/index.html)

[简体中文](GETTING_STARTED.md) | **English**
