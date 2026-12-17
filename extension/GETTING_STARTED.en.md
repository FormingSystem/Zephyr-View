# Getting started with Zephyr View: build your first firmware

[简体中文](GETTING_STARTED.md) | **English**

Start with a supported board and build one working image. Then add a module, change a configuration option or bring in your own hardware. Examples and animations ship with the extension. In an open project, choose **User guide** in the sidebar to return here.

Select **Zephyr View** in the Activity Bar. Your editor stays open. While the sidebar shows “Reading build target…”, you can switch projects, open the workbench or use **User guide** and **Search Zephyr manual**. Once the target is known, the sidebar enables the available configuration, build and debug actions. Select **Open Build** to detect the build environment and choose the application, board, build method and toolchain. Use **Workspace** for host tools and west, **Project configuration** for Kconfig and devicetree, and **Modules** for dependencies. These pages share one editor tab. In an empty window, select **Open folder…** in the sidebar.

When a page takes time to load, look below the toolbar for the current step, such as “Finding target compilers”. If loading fails, choose **Retry**. A hidden workbench waits until it is visible to refresh the environment. You can still start a build directly from the sidebar. The workbench remembers where you were reading in **Build** and **Workspace**. After changing the application, board, build directory or build method, return to the previous target to resume reading its expanded sections.

![Build form opened from the sidebar](guides/media/workbench-native-build-zh.png)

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

Choose **Search Zephyr manual** in the sidebar or search for **Search Zephyr Manual** in the Command Palette. In a C/C++ editor, you can also select `k_mutex_lock`, right-click and choose **Search Zephyr Manual**. Try searching for `mutex` or `UML`. Filter by **Zephyr docs**, **API** or **User guide**.

Open the manual without a selection. In **Browse by topic**, select a number to open the articles or API headers for a topic. In narrow windows, expand **Browse by topic** first.

- **Guides** groups tasks by getting started, project setup and builds, and design and debugging. Try [Look up code in the manual](guides/manual-lookup.en.md) to check a mutex return value and a serial setting in your build. If a build fails, use the symptom table in [Troubleshoot a build](guides/build-troubleshooting.en.md) to choose a check.
- **Zephyr docs** lists local articles by topic. For example, select **Kernel and threads → Synchronization** and open a file. In narrow windows, use the dropdowns. A topic with only one subtopic goes straight to its files. Previews use the original text. Pages that contain only links may have no preview.
- **API reference** groups headers by the same topics and shows API counts. Open a header to browse its contents or select a function or macro below it to jump to the declaration.

Type to filter the selected topic. Counts beside sources and topics show matching files. Each file counts once. If the topic has no matches, select a suggested topic to keep searching with the same query. **Back to topics** restores your list. **Search all** keeps the query and searches across sources. Press `Esc` to clear the query, then the subtopic, then the topic.

To find file system documentation, select the document count beside **Files and storage**, then choose **File systems**. Switch to **API reference** to browse headers for that topic. Where available, use the filters to narrow the list to flash, disks or persistent settings.

Select **☆** next to **Open file** to save the current section or API. In **Browse by topic**, select **★ Saved** to show or hide the list. Filter by source, title or path. Select an entry to reopen it or **×** to remove it. Each workspace keeps up to 80 entries per checkout and display language. If a heading has changed or its path matches multiple sections, search again.

A progress ring appears in the toolbar for long sections shown in full. Select **↑** inside the ring to return to the start of the section and keep your search and topic.

Topic names and bundled guides follow the VS Code display language. When a local checkout has matching editions, the manual prefers your language. It recognizes paired files under `doc/zh/build` and `doc/en/build` and names such as `locks.zh-CN.md` and `locks.en.md` in one directory. Single editions remain available in their original language. Chinese keywords for message queues also find `k_msgq` APIs.

When space allows, the manual shows results on the left and a preview on the right. In narrow or short panes the preview opens below the selected result. Press `↓` in the search box to enter the list, then use `↑` and `↓` to preview results. Choose **Open file** or press `Enter` on an expanded result to open the matching line beside the manual. Pressing `Enter` in the search box opens the first result on the page.

When searching long Markdown tables, the preview keeps the column headings and shows the range of data rows on screen. Narrow panes show a label above each cell. **Open file** takes you to the matching line and column in the source.

An API preview shows the declaration separately from the parameters and return values in its Doxygen comment. Unsupported or truncated comments appear as plain text. Follow a linked API name in the preview to look it up.

To see which API comments mention a given function, enter its full, case-sensitive name, such as `k_work_submit_to_queue`. Choose **API references** or **Referenced by** in the preview. Add a file name or keyword to narrow the results, for example `k_work_submit_to_queue i3c`. Each API appears once. Choose **Open file** to locate the first explicit reference in its comment (`@ref`, `@see` or `@sa`, including the backslash forms). For call sites in code, see **Callers** in Project panorama.

To find APIs tagged for interrupt handlers, search for `k_sem` and choose **ISR tag**. Results include only indexed APIs with an explicit `@isr_ok` or `\isr_ok` tag in their documentation. The preview highlights notes and warnings that mention interrupts. Select the line number beside the tag to open the header and check conditions such as timeout requirements. If no tags match, switch to **API** to read the declarations and comments.

If you encounter `-EBUSY`, select that code under the return values in an API preview, or search for `-EBUSY mutex` and choose **Error codes**. The results list only indexed APIs that explicitly document the code with `@retval`. Read the reason above the declaration, then choose **Open file** to select the code on its comment line in the header. For example, the comment for `k_mutex_lock` distinguishes returning immediately without waiting (`-EBUSY`) from a timeout (`-EAGAIN`). Choose **All** to find mentions in prose or examples.

To find APIs that use `struct k_mutex`, select `k_mutex` under **APIs by type** in an API preview. To find calls that involve waiting, search for `k_mutex wait` and choose **Type uses**. Choose **Open file** to select the type name in the header declaration. The index matches complete names in signatures, including `struct`, `enum` and `union` tags and names ending in `_t`. Searching for `k_mutex` skips `k_mutex_info`. Type aliases are not expanded.

In `prj.conf`, `.config` or `*_defconfig`, right-click a line such as `CONFIG_SERIAL=y` or `# CONFIG_SERIAL is not set` and choose **Search Zephyr Manual**. The lookup uses only the setting name. In Kconfig, right-click a `config` or `menuconfig` declaration, or a symbol such as `SERIAL` in `depends on SERIAL`. The manual adds the `CONFIG_` prefix.

Search for `CONFIG_SERIAL` on its own or select a linked `CONFIG_*` name in a document preview. **Current build** shows the last generated value in the selected target’s matching `zephyr/.config`. Select the line number to open that line. Sysbuild uses the main image. The manual reads only the generated file. It skips draft edits and command-line `-D` flags.

To find which APIs depend on an option, search for its full name, such as `CONFIG_SCHED_DEADLINE`. If there are matches, choose **Dependent APIs** to see the APIs that explicitly list the option in `@kconfig_dep`. You can also select an option under **Declared dependencies** in an API preview to check its current build value and related APIs. Select the line number beside the option to open the annotation in the header. If no annotations match, choose **All** to search the text.

A value of `n` means **Disabled**. **Not listed in this build** means the file has no entry for that setting. If you see **No matching build configuration**, check the application and board, then run **Configure**.

If a preview mentions both `CONFIG_SERIAL` and `CONFIG_UART_CONSOLE`, choose **Section settings** to check them together. For a shortened preview, choose **Excerpt settings**. Opening the list reads the build values. Each setting appears once, in order of first mention, with its enabled or disabled state, numeric value or **Not listed** status. Strings show **Set** and sensitive entries show **Value hidden**. Select a name to look it up or a line number to open the generated `.config`. Press `Esc` in the list to close it. Going back to an expanded list reads the values again.

When the same term appears several times in a section, use `↑` and `↓` in the preview to move between matches. Select the counter to return to the current match. **Open file** selects that text in the editor. With focus on these buttons, use `Home` and `End` to reach the first and last matches. API results still open the declaration.

To explore related sections after finding `k_mutex_lock`, choose **Contents** in a document preview or **Header APIs** in an API preview. These buttons appear for files with multiple indexed entries. Sections or declarations appear in source order. Type to search just that file. For multiword searches, sections containing the full phrase come first. Header declarations stay in source order. Press `Esc` to clear the filter, or choose **Back to results** to restore the original category, page and match. With focus on a result heading, use `↑` and `↓` to move across pages.

If a documented group in the same header has at least two indexed APIs, choose **API group** beside a declaration. Browse in declaration order or type to search just that group. For example, search for `unlock` in the mutex group to find the release operation. Press `Esc` to clear the query. With the box empty, press `Esc` to return to the previous results.

Choose **Find examples** beside an API declaration. For `k_mutex_lock`, compare the examples that use `K_FOREVER` and `K_MSEC(100)`. **Open file** takes you to the selected match. Choose **← Back** to return to the declaration.

In **Examples**, open the second `k_mutex_lock` sample and choose **Show context**. A border marks the selected block. Use the match arrows to move within that example. Choose **Example only** to hide the explanation and keep your place. Long sections show an excerpt around the code block.

If a Markdown or RST preview shows an excerpt, choose **Expand section** to read the surrounding steps. **Collapse section** returns to the same match. For sections longer than 65,536 characters, choose **Open file**.

The preview highlights the current match on its line in indented Markdown code and code blocks inside quotes. For hidden markup such as a link destination, the preview shows a separate source excerpt.

While reading a section, press `F3` for the next match or `Shift+F3` for the previous one. Navigation wraps within the active filter and keeps expanded examples in context. If focus is in an input, dropdown or dialog, return to the text first.

In Markdown and reStructuredText documents, parent sections appear above the preview title. Select a parent to open that section in the file’s contents. Choose **Back** or press `Alt+←` to restore your match, section filter and expanded preview.

To distinguish identically named sections, open **Find in results** and filter by parent heading and section title together. For example, enter `Receiver API` to find “API” under “Receiver”. The list keeps the original result numbers. In a narrow pane, hover over the parent heading to see the full path.

If filtering hides the item you’re reading, choose **Show current item** to see it temporarily. Choose **Back to results** or press `Esc` to restore the filter, page and scroll position. This also works in the list of matches within a section. Reopening the list during the same search reuses recently visited pages.

When a search returns more than 40 results, drag the slider below the list to preview the range on each page. Release it to load just the destination page and focus its first result. Press `Esc` during a drag to restore the original range.

When a section has multiple matches, click the list icon beside the match arrows to open **Matches in this section**. Each page shows up to 12 excerpts. Line and column numbers distinguish matches on the same line. Click an excerpt to jump there. An expanded section stays open. Use `↑` and `↓` to select a row, `Enter` to jump or `Esc` to close.

Click a highlighted match in Markdown headings, paragraphs, lists, quotes or inline code. Press `F3` to continue from there or choose **Open file** to see its line and column. Links still open their destinations. For multiple matches, long headings scroll with the text while the search controls stay in view.

Click a link to an indexed Markdown chapter to read it in the manual. For example, search for “Thread tutorial”, click **Thread tutorial** in the Getting Started table, then choose **Back to results** to return to your match. Hold `Ctrl` or `⌘` while clicking to open a separate preview in the editor. Unindexed documents and external links still open as before.

A Markdown link such as `threads/index.rst#thread_states` looks for a label before a heading in that RST file. The same label in another file does not affect the jump. If the target file contains duplicate labels, the manual keeps your place.

In Zephyr RST documents, click a highlighted heading, paragraph, list item or inline code match. For example, search for `mutex`, click the italic term in its definition and choose **Open file**. The cursor lands on the word inside the markup. Matches in hidden markup show the original text. API links and code samples keep their own actions.

Follow RST chapter links inside the manual. For example, click `ready state` under Scheduling to read the definition under Thread States. The reader links only unambiguous `:ref:` headings and `:doc:` documents in the current index. The header includes the parent folder for `index.rst`. Use **Previous view** to retrace your steps and **Back to results** to restore the highlighted match.

In a trusted workspace, scroll to Thread States to see the state diagram. Click the illustration to switch between **Actual size** and **Fit window**. Press `Esc` or choose **Close** to resume reading. The reader loads local Markdown and RST illustrations under `doc/` as they come into view. It supports SVG, PNG, JPEG, GIF and WebP up to 4 MiB per file. Remote images appear as alternative text.

Search for `Preemptive Time Slicing` and open the first scheduling diagram. Use the arrows above the image or the left and right arrow keys to browse local illustrations in the current preview. In a narrow split, choose **Actual size** and drag the image to follow the timeline. Closing the viewer returns you to the image you opened.

Use words from the same source line to filter across all pages. Enter `L98` to restrict results to line 98, or `L98:41 FIFO` to find a match at column 41 of that line when the line contains `FIFO`. Lines and columns start at 1. Clear the filter to show all matches in the section. While the filter updates, the previous rows are dimmed. Wait for the new results to select a row, or press `Enter` to open the first new match.

Enter `L20-40 FIFO` to find matches on lines that contain `FIFO` between source lines 20 and 40 inclusive. The search stays within this section. Select **×** next to `FIFO` to keep the range and try another word.

For several matches on one line, select the line number beside the filter (such as `L7`) to show that line alone. Select it again to remove the line filter and keep your keywords. Use `L7:5-18` for columns 5 through 18 on line 7, or `L7:5-L9:12` for a range across lines. The start of the match must fall within the range, including either endpoint.

When a keyword occurs both in copyable examples and elsewhere, choose **In examples** (`@example`) or **Outside examples** (`@outside`). Both counts follow your keywords and source range. Even at zero matches, select the active button again to remove the restriction and keep the other filters.

If a term occurs both inside and outside a Markdown table, open **Matches in this section** and choose **In tables**. For example, enter `@table RX` to keep only table rows containing `RX`. Select a match to highlight its cell and column heading. On narrow screens the heading appears above the cell.

The same filters work in regular RST `list-table` directives in the Zephyr manual. Search for `sys_clock_idle_enter`, select the match under `something pending` in **Timer Drivers**, then choose **Open file** to see the corresponding call. Long table excerpts repeat the column headings. You can copy code examples directly from cells. Unsupported directives retain their source text.

Search **Network Shell** for `CONFIG_NET_DHCPV4_SERVER` to see `net dhcpv4` and its prerequisites together. Narrow panes show one card per row. Wider panes show columns. Inline RST `csv-table` cells can contain commas, quotes and line breaks. Choose **Open file** to jump to the line containing the setting. Tables that reference external files or URLs keep their original directives.

Search the current Zephyr manual for `synchronization/mutexes.rst` and open **Scheduling, Interrupts, and Synchronization**. Select **Mutexes** to read the chapter, then **←** to return to the link. Relative paths distinguish chapters with the same title.

For CMake variables, search for `variable/*` and open **Variables**. A directory with more than 12 links offers **Filter titles or paths**. Enter `board revision`, choose **BOARD_REVISION**, then use **←** to return to the filtered list. Press `Esc` in the field to clear the directory filter and keep the manual query.

To compare two variables, open **BOARD_REVISION** and select **Previous** to read **ACTIVE_BOARD_REVISION**. The **Contents** controls follow the filtered list. Press **←** in the search bar once to return to the last link you read. With focus on either chapter button, use the left and right arrow keys to switch chapters.

Chapter navigation is available for directories with 2 to 128 entries. A filter appears above directories with more than 12 entries. Ordered and unordered Markdown lists work when each leaf item links to one local chapter. Lists with additional commentary keep their original formatting.

A group name can have a nested list beneath it. If two chapters are called `Setup`, enter `USB Setup` above the directory to narrow the list. When you open a chapter, **Contents** lists only the matches and shows their group paths, such as `Drivers › USB`. Going back restores the filter and focuses the last link you read.

In grouped directories with more than 12 chapters, use the group selector above the list. Choose `Drivers` to include its SPI and USB chapters, or `Drivers › USB` to search just that branch. The number beside a group is its total chapter count. In the filter box, press `Esc` to clear the text and again to restore all groups.

To jump directly between chapters, select the number in **Contents**. Enter part of a title or path, or type `#3` to find the third entry in the filtered list. The current chapter is highlighted. Press `Esc` to dismiss the list without losing your place.

To compare two chapters from the same directory, select **⇄ #number** to switch to the last one you read. Select it again to switch back. Hover to see the title. The reader remembers the section and reading position for up to eight recent directory entries. At the same pane width it reserves space for illustrations while they load. Updating the documents or rebuilding the index clears these positions.

A table of contents with `:glob:` expands `*` and `directory/*` to direct children with unique destinations in the current index. Hidden directives, oversized lists and unresolved patterns retain their source text.

You can also search by column in rectangular grids drawn with `+` and `|`. Search for `command` in **Shell command line execute request** in `smp_group_9.rst`. In **Matches in this section**, enter `arguments @col:2` to find both the argument description and the optional argument. **Open file** takes you to the matched word even if the cell wraps across source lines. If several rows share a label in the first column, you can find each one by that label. Try `nrf5340dk @col:6` in **Hardware support hierarchy** in `board_porting.rst` to locate `cpuapp` and `cpunet` separately. In SMP packets and ZMS storage layouts, selecting a match highlights all bytes in the field. The `@col` filter uses the starting column. On narrow screens, fixed-width permission tables show only nonempty entries. Tables that cannot be reliably parsed keep their source layout.

In the Shell manual, search for `Ctrl+` in **Meta Keys Feature**. Open **Matches in this section** and type `cursor`. The filter checks other cells in the same table row even when the action spans several source lines. Choose `Ctrl+b` and open the source to go to the shortcut itself. A line filter such as `L702` applies to the original match location.

In the West manual, search for `foo` in **Built-in Configuration Options**. Choose **In examples** to see configuration snippets. In **Matches in this section**, enter `@table @example manifest.project-filter` to limit hits to examples in that option’s row. In Markdown and RST code blocks, click a highlight to jump to the match. API links still open their declarations.

In Markdown tables, `<br>` and `<br />` start a new line inside a cell. Inline code and escaped text remain literal.

When several rows contain the same value, open **Matches in this section**. Matches in regular Markdown tables include text from another cell in the same row, such as the device name. When several columns in that row match, use the column name beside each result to choose the right cell.

Column order can vary between tables in a section. After searching for `bus` in Markdown or RST tables, type `USB Receive` in **Matches in this section** to narrow the results to matches under `Receive` in rows containing `USB`.

In a narrow split, the ZMS layout shows byte ranges above the fields. For example, `offset` occupies bytes 8–11 in the 32-bit ID format. Widen the reader or select a header match to see individual byte numbers.

The reader uses theme colors for Zephyr RST notices and Markdown alerts beginning with a line such as `> [!NOTE]` or `> [!WARNING]`. You can copy code examples inside a notice. **Open file** takes you to the current match.

In a trusted workspace, select a Zephyr `:zephyr_file:` reference to open the source in the current checkout or reveal a directory in Explorer. For example, search for `timer` in Contributor Expectations. Select **kernel timer** to open `kernel/timer.c` or **Kernel timer tests** to find the test directory. Hover to check the path. Indexed chapters still open in the reader.

Local source links in Markdown and RST can use `#L12` to jump to a line or `#L12-L18` to select a range, including the last line. The reader warns you if the file is missing or the line numbers are out of range.

When matches span two to four data columns, click a column button to filter. For more columns, use the dropdown. The count beside each column shows how many hits match your words and source range. Columns with no matches are dimmed. After filtering by column or text, only matches within the filter stay highlighted. Click another highlight to update the line, column header and match number. Press `F3` to continue within the filter or choose **Open file** to see the source. Links still open their destinations. On a match in a data cell, choose **Only column 2** above the preview. The number follows the current cell. Press `F3` to search down that column. Choose **Column 2 ×** to restore all columns and keep your search terms and current match. For example, `@col:2 RX` keeps matches in the second column of rows containing `RX`. Columns count from 1 on the left. Headers and separators are excluded. If tables use different headings for the same column, only the number appears. Choose **All columns** to keep your other terms.

Suppose 3 of 12 matches in the section share a line with `FIFO`. Enter `FIFO` and choose **Show only 3 matches**. Use `↑` and `↓` to visit those three matches or `Home` and `End` to reach the first and last. The current match stays selected if it qualifies. Otherwise you start at the first match. Reopen the list to change the filter or press `Esc` to cancel an edit. Choose **×** beside the filter to restore all matches at the same file position.

Choose **Find in results** beside the result count to filter the current category by title and file path. For example, search for `k_` under API, then enter `kernel.h k_mutex`. Enter `#401` to find item 401 in the original results. Select a result to jump across pages without changing the query or category. Press `Esc` to cancel.

For lists of more than 12 results or section matches, drag the slider to preview the range. Release it to jump straight to that page. Choose **↩** to return to the item you are reading. The button disappears if the filter excludes that item. With a row focused, use `Page Up` and `Page Down` to turn pages or `↑` and `↓` to move one row at a time across pages.

To read the matching entries in order, click **Show only 5 results** below the list. The number varies with the filter. Previous, next and paging now stay within this set. Click **×** beside the filter to return to the same entry in the original list.

Use **‹** and **›** below the search field to step through results across pages. Click the count to locate the current item. With focus on these controls, use `←` or `→` to step and `Home` or `End` to jump to either end. Examples keep the same context mode as you browse. **Back** still returns directly to your previous search.

You can also select **Examples** directly. Each result is one complete code block from the documentation or user guide. All search terms must occur in that block. A full indexed API name or `CONFIG_*` name matches whole identifiers only. Text matches can include comments. Use **All** to find blocks that exceed the preview limit, have no closing fence or use unsupported options.

Try searching for `west spdx` in **Examples**. The results include indented RST code blocks in steps and notes. Choose **Show context** to check the preceding instructions. Captions appear above the code. **Copy example** copies just the code, and **Open file** uses the original line and column.

Search for a full API or configuration name such as `k_mutex_lock` or `CONFIG_SERIAL`. The number beside **Examples** counts complete blocks. Two calls in one block count once. Choose **Find examples** beside the API declaration, then **Back** to return. You can search and copy complete fenced code blocks in Markdown lists and block quotes. Copying strips list indentation and quote markers and keeps any `>` in the code. Opening the source preserves the original column.

To find two names in the same code block, search for `k_mutex_lock` and choose **Examples → Find in results**. Select `K_FOREVER` to keep only blocks that also mention that macro. The picker suggests up to five names that narrow the results and shows the block count for each. You can also type a complete name such as `@k_mutex_unlock` to match an indexed API, macro or `CONFIG_*` option. Matching is case sensitive. Select **×** beside the filter to return to the same example in the original list.

To combine filters, click **+** next to each name. The count shows how many blocks match all the filters. Choose **Show only … results** to apply them. You can combine file and API names in the search box, as in `zms @K_FOREVER @k_mutex_unlock`. Type part of the last name and choose a suggestion to complete it.

After applying a filter, choose **Edit filter** to preview another combination. With several terms, choose **×** on one term to remove just that term. Use the button at the bottom to apply the change or press `Esc` to cancel. If the example still matches, you keep your reading position. The list shows the first matching line in each code block.

When you narrow the list, a result that still matches stays open at the same occurrence, including its section context and any open API declaration in the example. If the filter excludes it, the first matching result opens.

In the first `k_mutex_lock` example, choose **API · 2** above the code. Use the dropdown to compare the declarations of `k_mutex_lock` and `K_FOREVER`. The count covers distinct identifiers matching indexed API or macro names with the same case, including mentions in comments. For multiple declarations of a name, choose **1 / 2 ›** to cycle through them. Select the header and line number to read that declaration’s documentation, then choose **Back** to return to the example.

To find examples that use two APIs together, select `K_FOREVER` in a `k_mutex_lock` example and choose **Filter by API**. The list opens with `@K_FOREVER` filled in. Apply the filter and repeat from another declaration to narrow the results further. Press `Esc` to cancel the preview and keep your place. To widen the search, choose **Find all examples**, then **Back** to return to your filters and declaration.

You can also click a name with a dotted underline in the code. Select `K_FOREVER` to inspect the macro, then `k_mutex_lock` to switch back to the function. Matching names in that example are highlighted together. Press `Esc` to close the declaration.

If a name occurs several times, click one occurrence and choose **Find in example** below its declaration. An outline marks that occurrence. Use `↑` and `↓` to move between occurrences, or click the counter to reveal the current one again. Choose **Back to declaration** or press `Esc` to return to the same declaration. Your section and original search position stay in place.

Choose **Copy example** to copy a complete code block with its internal indentation. If the excerpt is cut short or the block format is unclear, open the original file. Even when VS Code associates `.config` with C or C++, looking up a configuration line uses only the setting name.

Choose **← Back** or **→ Forward**, or press `Alt+←` or `Alt+→`, to restore a query, category and reading position. The manual keeps up to 24 steps, including lookups from the editor, concurrency diagram and preview links. Typing a query counts as one step.

When at least two other visits are available, click the clock beside the search field to open **Reading history**. Filter by query, title, path or line number. Separate terms with spaces. For example, try `mutexes.rst L146` to find a line you visited. Click a visit or press `Enter` for the first match. Press `Esc` to close the list. Skipped visits remain available through Back and Forward. Switching indexes clears the history.

Use the parent section and result number to tell identical headings apart. Enter `Receiver #2` to find a visit under “Receiver” that ranked second at the time. The exact rank `#2` excludes result 20. With a visit focused, press `Home` or `End` to reach the first or last match.

When you open the manual, Zephyr View indexes `.rst` and `.md` files under `doc/` in the selected local Zephyr checkout and selected documented API declarations under `include/zephyr/`. This includes build documentation in `doc/build/`. It skips other `build` directories, `releases` and `images`. Without a valid local checkout or in an untrusted workspace, search covers only the bundled user guide.

As you type or revisit recent pages, the manual reuses matching results for shorter query prefixes and cached pages when possible. While the manual is open, saving an indexed Zephyr document or header in VS Code normally rereads just that file. If you open the same checkout through a directory junction or symlink, the manual also recognizes document saves through the other path. Saving the active image’s `.config` through an alias also refreshes the displayed settings. Switching checkouts, saving a new eligible file or exceeding an indexing limit triggers a rebuild. Choose **Reindex** after external edits. Closing the manual tab releases the cached index.

## Build your first image

1. Open **Zephyr View → Workspace setup**. Check the detected Zephyr sources, SDK and Python. You can point to existing local tools or install missing components under **Environment setup**. Check that the tools and build settings belong to your project.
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
