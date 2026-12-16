# Follow a message through a visual program

[简体中文](visual-program.md) | **English**

Select **Zephyr View** in the Activity Bar. If you already have a build target, select **Programming Studio** in the sidebar. To choose an application first, select **Open Build**. The studio opens the project panorama beside the source editor. For the offline exercise below, choose **New program design…** and create a blank design, then choose **Play firmware example** in that document to load the bundled graph and QEMU recording.

![Select program nodes and replay values captured from firmware](media/visual-program.gif)

## Follow the signal

1. Select `sensor` on the left and inspect **Architecture**. An arrow goes from the sending thread to the `samples` message queue. A second arrow goes from the queue to the receiving thread `relay`. Select a connection to inspect its operation.
2. Pause **Playback** in the right dock and step through the records. Find **42** at the `publish` send and **42** again at the `read` receive. Inside `scale`, the condition succeeds and `double` produces **84**. Follow the highlighted C line in **Generated source**.
3. Switch to **Control flow** and select `scale`. Both outcomes of the condition appear in the design. The recording highlights the branch taken on this run. The `ready` semaphore passes a permit. A value shown at give or take belongs to that thread. The `counter` mutex protects a shared counter update.

Select an entry point, thread, function or kernel object in the library on the left. Drag the canvas background to pan or use Ctrl + wheel to zoom. If a node has moved out of sight, use the canvas toolbar to locate the selection or fit the diagram. Edit instruction order and arguments under **Properties** on the right.

## Model thread interactions with UML

Open **UML modeling…** in the studio or select **Design and analysis → UML modeling** in the Zephyr View sidebar. In the form, click the sequence template under Interactions, keep its suggested filename, browse for a folder and create the diagram. The folder field also accepts a workspace-relative or absolute path. To narrow the catalog, search for `sequence`. Select preview on creation to show the rendered diagram alongside the file. Rename the participants to match your threads and label the arrows with actual C/C++ calls. Use the form’s open button to resume an existing diagram.

![Creating and previewing a thread interaction diagram in Programming Studio](media/uml-modeling.gif)

[UML modeling form](media/uml-modeling-chooser.png) · [Sequence diagram beside its source](media/uml-modeling-sequence.png)

For drag-and-drop editing, select **UMLet** in the same form, review the folder and `.uxf` filename and create the canvas. Opening an existing `.uxf` also launches the graphical editor. Double-click a class in the palette, drag it into position, edit its name and members in Properties and save the layout. [View the canvas](media/uml-free-layout.png)

If the name is taken, choose **Open existing diagram** to inspect the file, or choose the suggested name, for example **Use sequence-2.puml**. Suggestions skip existing files. Accepting a suggestion only fills the name field. Check the folder and preview option, then select **Create diagram**.

The picker offers 14 starting templates. Use a sequence diagram for message order, a state machine for waiting and recovery, or a timing diagram to compare signals over time. The preview action offers the PlantUML extension when it is missing. For offline rendering select `Local` for `plantuml.render` and provide Java and the required Graphviz tools. If the Java runtime you want is outside your terminal’s search path, set **PlantUML: Java** in VS Code to the path of that Java executable. Templates and text editing ship with Zephyr View. [PlantUML extension](https://github.com/qjebbs/vscode-plantuml)

## Read SD card data structures as a UML class diagram

In the studio’s project file search, open `include/zephyr/sd/sd.h` from a Zephyr checkout and select **UML classes**. Start at `sd_card` and find the field `func0`. The filled diamond is at the `sd_card` end because the card stores an `sdio_func` by value. In the other direction, select the association labeled `card` to locate `struct sd_card *card` on the right. This pointer lets the function find its owning card. Select a type, member or edge to check its own source declaration. [Zephyr example header](https://github.com/zephyrproject-rtos/zephyr/blob/25c8f4a23988dd3b2cfb463613622738298c2d6c/include/zephyr/sd/sd.h)

To follow a relationship, select the connection and choose **Focus this type** on the other card. The diagram keeps your zoom and brings the same connection into view. On narrow cards, the button moves beside the type information to leave a full line for the name. Selecting the type name still opens the source. The back and forward buttons to the left of the type picker restore the relationship page, selection, zoom and expanded cards. The diagram retains up to 32 steps until you leave it or the graph changes. Narrow panes show the focused type above its neighbors.

Choose **Find** in the class diagram toolbar. Browse **Types**, **Members** or **Relationships**, or combine a field, file and line number as in `screen controller.h L13`. Select a result to reveal and highlight the member or link without moving the editor cursor. Click the member or link in the diagram to open the source. Large collapsed types show just the members near the match.

To see which fields connect two types, choose **Find → Types** and select **Path · N** beside the destination. The number is the shortest path length. Use **Previous link** and **Next link**, or select a link and field in the dropdown. You can read a link in reverse while its arrow keeps the original direction. If several paths are equally short, the diagram shows the first in model order. Choose **Back to start** to restore the original selection and zoom.

To follow a type path in source, select a marked field or link, or select its declaration in the editor. The diagram moves to that segment and keeps the fields chosen on other segments. After **Back to start**, use **Forward** to resume the path.

When a path has more than 10 field links, select the current link in the path bar to open **Find in type path**. Combine type, field, file, link number (`#3`) and line (`L42`) to filter the list. Each page shows up to 10 matches. Select **Current link** to clear the search and return to the selected link.

If a path spans multiple steps and one step has parallel field links, choose **By step** in the search window. Each row shows how many fields match in each direction. Selecting a step restores its chosen field if it still matches, or the first matching field in that step. Choose **By link** to inspect individual links.

When a class diagram or type path search spans at least three pages, drag the slider to preview a page’s result range and the first and last declaration lines. Release to change pages. The diagram stays in place until you select a result.

For the same query, **Types**, **Members**, **Relationships** and other filters keep separate pages and scroll positions. Switch back to **Relationships** to continue from the last field you read. Changing the query or scope or rebuilding the index resets these positions.

Select a field in the class diagram search, then search for and select another member. Choose **Back** and open **Find** to see the first field’s search text, category, page and scroll position. **Forward** and **Diagram history** also restore the corresponding search. Closing the dialog without choosing a result leaves the saved search intact.

Hover over a field, line or label to highlight the declaring field and both endpoint types. If a field links to several types, all its visible links light up together. You can also focus a field or label with the keyboard. **Incoming**, **Outgoing** and **Self** refer to the focused type. Moving away restores your selection.

If the declaration, connection label and target type of a selected relationship cannot all fit in view, choose **Locate declaration**, **Locate connection** or **Locate target type** to move between them at the current zoom. The arrow points from the declaring field to the target type even when you started at the target.

When searching a class diagram or its adjacent relationships, choose **Current item** to see the selection in context even if it is on another page or outside the filter. Choose **Back to results** to restore the filter, page and scroll position. Use **Current member** or **Current page** for members and **Current link** for a path.

To navigate from code, open **UML class diagram** under **Project source** and click the first line of a member declaration in the editor. The diagram opens the matching page, reveals the member and highlights its link. If several members share a line, place the cursor within a field name such as `tx1` or `tx10` to highlight its link. Click a link, its label or a field name to go to the first column of that name. If the column is unavailable, choose **Find · 2** (the count varies) and pick the member. Clear the search field to search the whole diagram.

To find a field by location, choose **Find in class diagram** and enter `L3:81`, `3:81` or `batch.c:3:81`. A position inside a field name shows the starting column of that field. You can use the same format for members, adjacent relationships, fields in one declaration, type paths and reading history.

Select the `host_props` relationship on `sd_card` to read the member declaration in `sd.h`. Select its target, `sdhc_host_props`, to see the host controller properties in `sdhc.h`. Use the source pane’s back button to return to `sd.h`. If a header is open with unsaved edits, the diagram reads the editor buffer.

![Following the SD card member to the host controller type](media/uml-header-navigation.png)

![SD card types and the corresponding source line in a separate studio window](media/uml-class-diagram.png)

The type picker in the upper left sets the diagram focus. Each group shows up to four immediate neighbors and up to five links between any two types. Use **Previous relationships** and **Next relationships** to page through the links, or select a field declaration in the editor to open its group. Choose **Show remaining members** to expand a type. When paging between relationships for the same two types, the canvas keeps your place. If the new labels are outside the viewport, it scrolls just enough to bring them into view.

After zooming in, drag the split divider to resize the pane. The diagram keeps the current group in view. If you have scrolled elsewhere, resizing preserves that view. Use the locate button to return to the current relationship. With two cards side by side, expand a long member list to see relationship labels next to their declaring fields. Page through the groups to compare each field with its target type. When space is tight and a group of expanded fields points to one type, the target card moves below the labels. Click a line on the right to select that relationship. In a narrower pane the cards stack vertically.

Select a field near the end of a long list to see the group of fields, labels and target type together when space allows. Smaller panes prioritize the selected relationship. Back and Forward restore your reading position.

If the selected type has several neighbors and multiple links to one neighbor, select the group number below the diagram and choose **By type**. Each row shows one type with counts for incoming, outgoing and self links. Select a type to browse its fields. Use **← Types** to return to the same page with your search and direction filters intact.

When multiple fields match between two types, choose **⇄** in the bottom bar to switch to the other type. The diagram keeps the selected field and filter, and shows the direction from the new perspective. Use the arrows to continue through the remaining fields between those types.

Drag the background to pan. Hold Ctrl and scroll to zoom around the declaration or connection label under the pointer. Choose **Center selection** to restore 100% and return to the selected declaration, connection or target type. The locator highlights your current position.

When several cards connect to one type, follow a line to its field row. Hover to distinguish links from the same row. If several connections on this page share a declaration, hover over a field under **Links from this declaration** to preview just one connection. Click the field to locate its connection or the declaration row to open the source.

When links from one declaration span pages, click a field with a chevron to follow it to the adjacent page. The central type stays in place. Choose **Back** to return to the previous field. To skip several pages, choose **All…** and select a field in **Find fields in this declaration** to reveal its connection.

Use the arrows at the bottom to cycle through matching fields. Click the **Fields** count to reopen the filtered list. Choose **Back** to return to your starting point or **End field navigation** for all relationships.

Choose **Focus this type** at the other end of a connection to continue with the same filter, field and position. Group numbers follow the order at that end. If several fields share a declaration, hover over a field name to highlight its connection. Click the name to select the connection and open its source line. Ambiguous names keep the whole line highlighted.

A dotted underline marks a field whose connection is in another group. Click its name to show the group, select the connection and open the source. If the jump takes you outside your filter, use the back arrow to restore the filter and your position.

In a narrow split, links follow separate tracks around the card. Hover over a bend to trace a single relationship. When a group of links spans member pages, click a field marked `↑` or `↓` on the card to see its declaration on an earlier or later page. The editor stays in place.

After switching types, **Back** and **Forward** restore the last declaration, connection or target type you viewed. Resizing the split keeps a previously visible item in view. With no selection, use **Center current type**.

With five or more groups, drag the slider below the class diagram to preview group numbers and field names. Release to redraw the diagram. After filtering, the slider moves between individual matching fields. Use the step buttons for fewer than five results.

When you change relationship groups with the arrows or release the slider, expanded class cards bring related fields together. For example, members 11 through 15 appear on one page even though they normally span two. If the fields span more than 12 members, the card shows the page with the most connections. Page through the members manually to inspect other fields without changing groups.

For example, when reviewing incoming links to `Port`, expand the `Controller` card and hover over the dotted underline on `tick` to preview `Controller → Clock`. Click the field name to switch to `Controller`, select its connection and reveal the exact source column. Click elsewhere on the row to open the line. Going back restores the group, member page and filter for `Port`.

Select a matching field or its link to update the match number and keep the filter. The diagram also follows the editor to other matching fields. Select the match number to reopen the list at the current field.

In a **Project source** class diagram, choose **Browse members** on a type with more than 96 members. Each page shows up to 12 members. Use the arrows to change pages and click **▴** on the right to collapse the list. Selecting a member in the source, search results or a relationship opens its page directly.

Click the underlined member range to open **Find member**. Search this type by name, ordinal such as `#123`, source line such as `L42`, or a combination. For more than two pages, drag **Jump to member page** to move through the list. Choose **Current member** or **Current page** to return to your place.

For example, center the diagram on `Port` to see which types reference it. Search the neighboring `Controller` card for fields that refer to `Port`. Moving between groups keeps `Port` in the center. Selecting the field in the source editor keeps the same perspective. If several fields share a line, click a field name to select it by column. Back and forward restore the direction and group number. Selecting a field that refers to a different type centers the diagram on the declaring type.

If the type has both linked and unlinked fields, choose **Linked only** to hide unlinked fields in the results. You can still filter by name or position. Select a result, then use **Previous match** and **Next match** on the card to follow matching fields and their connections across pages. Choose **×** to finish and keep the current highlight.

When at least two other locations are available, open **Diagram history** with the arrow beside the back and forward buttons. Search by type, field, file, field number such as `#24`, or line such as `L42`. Select an entry to restore the type path, zoom and highlighted field. Back and forward still visit the locations in between.

To see which types reference the current type, choose the page number or the **Links** count below the diagram. In **Find adjacent relationships**, select **Incoming**. Use **Outgoing** for types referenced by this type or **Self** for self-references. Only directions with matches appear. Filter by field name or a line such as `L42`. Select a result to highlight its field and connector while keeping the same type in focus.

For incoming links, select a marked field or connector to open the file declaring the field. Move the editor cursor to another matching field to update the link and match number while keeping the focus type and filter.

Select one of several matching links. Use **Previous relationship** and **Next relationship** below the diagram to cycle across groups. Select the count to reopen the filtered list. Choosing a connector or an unambiguous field on the diagram updates the position. Choose **×** to end relationship navigation and restore group paging with the current link highlighted.

To share the diagram, choose **Export PlantUML…** and save a `.puml` file. It contains the resolved types and relationships for the current file. If PlantUML is installed, choose **Preview with PlantUML** after saving to use its configured local or server renderer. The built-in view and export both work offline. [PlantUML extension guide](https://marketplace.visualstudio.com/items?itemName=jebbs.plantuml)

## Trace a pipeline, a sequence and a control-flow branch

Choose **Play firmware example** and switch to **Pipeline**. Follow `sensor → samples → relay` from the producer through the queue to the consumer. Select an endpoint to locate its operation. To investigate a particular value, switch to **Sequence** and select the call to `scale` or its return. The firmware recorded an input of `42` and an output of `84`. Vertical order follows the capture. Measuring elapsed time requires timestamps. Switch to **Control flow** to inspect both exits of the corresponding condition.

![Follow the pointer through the pipeline, recorded sequence and corresponding step](media/program-diagrams.gif)

## Follow an existing application in the native editor

Open **Programming Studio → UML design diagrams** and choose **Function activity** or **Application communication**. Both views also open directly from **UML modeling → Generate from application source**. The activity diagram follows the selected function through decisions, loops, early returns and jumps. The communication diagram covers the application and its connected dependencies. Follow a task entry, callback or queue operation to its source. Messages represent static relationships. Observe actual scheduling in the debugger.

Select a function or statement in the project panorama and click **Open UML activity diagram** in its details. For a communication object such as a queue, click **Open UML communication diagram** to follow its senders and receivers. **Return to panorama selection** restores the original selection and viewport.

In a large diagram, open **Activity nodes** or **Participants**. Filter by type and search by name, path or line number such as `L42`. Select a result, open **Connections** and filter by **Incoming** or **Outgoing**. Select the name at the other end to follow it, or choose the message or link label to inspect the connection.

Each page lists up to 20 items. Combine a file name, keywords and an exact location such as `L26:3`. Selecting a node on the canvas opens its page. If the filter excludes that node, choose **Current** to inspect it, then **Back to filter** to restore the list and scroll position. Press `Esc` to return to the filter, again to clear it and once more to close the list.

In an activity diagram or the full communication diagram, select a node name in **Connections**. Use **←** and **→** next to the title to retrace the nodes you visited. Hover for the destination. Going back restores the filter, list position, selected call and canvas view. **Previous step** and **Next step** still follow the execution path.

Hover over a connection or focus it to highlight the visible wire and endpoints on the canvas. Move away to clear the preview. Click a wire on the canvas that the list has yet to load or that your filter hides. The **Selected** row above the list shows the connection without clearing the filter.

If the other end of a long wire is off screen, select the wire and click either endpoint name below the canvas. A dot marks a visible node. An arrow points toward a partially or fully hidden node. Clicking the name centers the node and keeps the zoom level and selected message.

When messages share a wire in the communication diagram, select it and click **1 / N ▾** below the canvas to open **Find messages on this connection**. Filter by argument, condition, file or `L42:3`. Enter `#21` to find message 21 in the current scope. Each page shows up to 20 messages. Cancel to keep your selection and zoom.

To see when a message occurs, click its diamond-marked condition to **Show decision in activity**. Compare the two locations with **Go to message statement** and **Go to decision** at the current zoom. Choose **Return to message** to go back. Conditions with no confirmed enclosing decision and preprocessor conditions remain text labels.

In the full **Application communication** diagram, open **Messages**. Combine participant names, call arguments, files or a location such as `L37:9`. The list shows up to 20 messages per page in source order. Filtering keeps the canvas in place. Select a call to locate the message and its source, or either endpoint to center that participant. In the search box, use `↑` and `↓` across pages.

To find the statement behind a message, select the exact message by line and column. If Studio can identify the function that executes the statement, choose **Show in activity** in the details. A queue read, for example, takes you to the statement in the reader function. Choose **Return to message** to restore the selected message, filtered list and canvas position. After switching functions or refreshing the source index, select the message again.

From a function activity diagram, select a statement with a call and choose **Show in communication** in the details below or the context menu. For a statement such as `update_panel(ready())`, use the function name, line and column to pick `ready()`. Studio opens the relevant page of participants in the application communication diagram and selects the edge and message. Choose **Return to activity** to restore the node, filter, pan and zoom. This action requires an exact call site. If the message is missing from the diagram, an inline notice explains why the jump is unavailable.

Select a directed message `A → B`. Choose **Upstream** to see who sends messages to `A`, or **Downstream** to see where `B` sends messages. Filter the list, then select a message to continue. As you follow successive messages in one direction, the diagram highlights the links you followed. Changing direction highlights only the connected path in the new direction.

When this level has several participants and at least one has multiple messages, choose **Group peers** to group the matches or **Source order** to list individual sites. Grouping starts automatically if one participant has more than a page of messages. Select a group with one match to jump directly to it. For multiple matches, open the group and choose a message. Select **‹ participant name** or press `Esc` to return to your place in the group list. If you changed the query in the group, press `Esc` once to clear the new query first.

Use **Back** and **Forward** to revisit each message with its query, list position and canvas zoom. Going back and choosing a different call site or branch clears the forward history. To inspect nearby participants, choose **Focus connections**, then **Back to full diagram** to resume the original path. Outside a group, press `Esc` to clear the query. With the box empty, `Esc` goes back one step or closes the list at the top level.

In **Application communication**, select a participant and choose **Focus connections**. Choose **Upstream** to see who sends it messages or **Downstream** to see its recipients. Counts show distinct direct neighbors. **All** counts each neighbor once, even if messages travel both ways. Only **All** shows self-links and undirected connections. Select a neighboring card to keep following the same direction. When that path ends, the diagram switches to **All**.

With more than six neighbors, choose **Browse groups** and use the arrows to view six at a time. Grouping starts automatically above 40 neighbors. Messages in both directions and repeated calls involving the same neighbor stay together. Choose **Show all** for an overview, then **Browse groups** to return to the selected message’s group.

In **Focus connections**, open **Connections**. Filter by participant, message or source line. Combine terms with spaces, for example `sync_panel L9`. The canvas follows the filtered list. Choose a message to locate it or a participant to go deeper. Going back restores the previous filter. Press `Esc` to clear the query and again to close the list.

When only one connection matches, the details open automatically. **Matched 2 / 4** means that navigation visits the two matching calls out of four. Choose **All 4** to inspect the surrounding calls, then **Matches 2** to focus on the matches again. Clearing the search restores the original selection and canvas position.

When a connection carries several messages, select the line or **Messages × N** under **Connections**. Use **Previous** and **Next** below the diagram to follow the source by file path, line and column. Navigation stops at either end. With focus on the message bar or a detail row button, press `↑` or `↓` to move one message and `Home` or `End` to reach the first or last. Each page holds 20 messages. Choose **Open source** to focus the editor or **Locate in project panorama** to follow the selected message there.

Choose **← Back one level** to retrace your steps or expand **Path N** to return to an earlier participant. The diagram restores the direction, selected message and canvas position. The path records your browsing history. A `⋯` marks a search jump beyond the direct neighbors. Use the message arrows to check who actually communicates. **Back to full diagram** restores the original selection, position and zoom.

Choose **Save as PlantUML…** to create an editable design. The studio follows subsequent source edits while the saved file retains your manual changes. Open that file in the current workspace and use **Return to function activity** or **Return to application communication** above the first line to revisit the latest analysis. A saved activity identifies its original function by source file, name and signature.

Programming Studio opens on **Project panorama → Application design**. During initial indexing, the status at the top shows the current stage and the number of files processed. Select **Analyze application** to reread the target’s compilation database, sources and includes and follow the same progress display. Studio parses C/C++ in the background and updates the index incrementally as you edit. If no compilation database matches, the status explains that Studio infers the scope from the application directory. The call graph, object trace and concurrency views share the index. Studio draws the **Object trace** and **Concurrency** diagrams when you open their tabs.

In the function search box in **Project panorama**, type `init drivers/uart` to find functions with `init` in their names and `drivers/uart` in their file paths. The first word matches the function name. All remaining words must appear in the path. Search ignores case and accepts both `/` and `\`.

To see inactive code in the editor, select the application, board and build directory in a trusted workspace, then run **Configure**. Zephyr View connects the selected image’s `compile_commands.json` to an enabled Microsoft C/C++ or clangd extension. Each source file gets its own macros, include paths and forced headers from its compile command. Switching to another configured build updates the inactive regions. Clearing the build configuration detaches the editor from the old build. If clangd could still discover another Zephyr database in a default location, Studio suspends that lookup until you select a valid build or remove the old database. With both language extensions enabled, Studio uses Microsoft IntelliSense by default. Set `C_Cpp.intelliSenseEngine` to `disabled` in the VS Code workspace settings to use clangd, or restore `default` to switch back. An explicitly configured compilation database or C/C++ configuration provider takes precedence.

**If Studio shows a function but F12 cannot find its definition**, check the language service notice at the top of Studio. Select Microsoft C/C++ or clangd and enable one of them for this workspace in the Extensions view for macro information and semantic navigation.

If neither service is enabled, keep Studio open. Once the selected build is indexed, press F12 on a direct function call in a C or C++ source file. Studio returns a single verified implementation. Wait for pending index updates to finish and use a language service for overloads, indirect calls or unresolved build conditions.

In **Project panorama → Control flow and relationships**, the flowchart opens at the current function or the application entry. A single clickable call path sits above it. Long paths automatically collapse the middle levels. This static path can start at a function other than the application entry.

When the call list and flowchart sit side by side, drag the divider to resize the list or double-click it to restore automatic width. Press `Tab` to focus the divider. Use `←` and `→` for small adjustments, `Home` for the minimum width, `End` for the maximum and `Enter` to restore automatic width. Resizing the list preserves the flowchart zoom.

- **Next level** lists calls in the current function. Calls to the same implementation form a group. Select a line and column to locate a particular call. When Studio identifies a unique implementation, select the function name to open it. You can also select that call in the flowchart and choose **Enter callee** in the details to append it to the path.
- **Callers** lists the direct callers. Select a caller’s name to change the path while keeping the current target in view. Select **Go to caller** on that row to open the caller. If the path is unknown and several call sites are possible, choose one first. Even with just one caller, use column numbers to distinguish the two calls in `sample(1) + sample(2)`.

  After **Go to caller** or `Shift+Enter`, choose **↩ Back to callers** to retrace the caller lists one level at a time. The most recent 8 levels keep their file filter, search terms and selected call site.

For repeated calls, **Callers** and **Next level** show the location, expression and innermost condition together. Hover to see outer conditions. Try `update_led DONE` to find calls with `DONE` in the arguments. Add `L4:10` for an exact line and column.

To follow a specific call in a group, click **→ Enter function** at the end of its row or **↖ Go to caller** in **Callers**. Returning selects the original call site, using the column to distinguish calls on the same line. The shortcut is unavailable for recursive calls and unresolved targets.

When several call groups match and a group has multiple sites, use **⇈** or **⇊** to move directly to the previous or next group. Returning to a group restores the last call site down to its column. Use **↑** and **↓** to move one site at a time. If you keep typing a function or file name and the matching groups and sites stay the same, returning to a group still finds the exact occurrence, even the second call on a line.

Switch directly between **Callers** and **Next level** for the same function. Each side keeps its filter, expanded groups, current call site and scroll position. Choose × or press `Esc` in the filter to see the full list. Choose **↶ Restore filter** to recover your query, expanded page and position. Switching functions or closing the list releases the saved page.

When grouped by function, use **Previous call group** and **Next call group**. If you broaden or replace the filter, returning groups restore the last call site by line and column. When that call no longer matches, the group opens at its first match. The arrows also work with an empty filter. Hover over an arrow to preview the neighboring function and, when available, its file, line and column. At a page boundary, **Next call group** adds just one group. Use **Show more** for a full page. After you enter a callee and return, each of the last 24 groups remembers its call site. If you visit a different call in **Source order**, the group arrows in **By function** now take you to that line and column.

Try `L20-40 update_led` to narrow calls to a block of code. Use `L8:3-14` within a line or `L8:3-L10:15` across lines. Both ends are inclusive. Only the start of the call counts. Filtering keeps the chart and editor in place.

In the direct callers or next level filter, type a query and press `↓` to focus a match. Press `Enter` to select it. With one group, you can also click `↵`. This keeps the current call if it matches, or selects the first match shown. At a call site, use `↑` or `↓` to visit adjacent direct calls across filtered groups, stopping at either end. Callers preview the path. Next level reveals the call without entering a function or asynchronous handler. Use `Home` and `End` for the first and last sites in the group. Press `Esc` to return to the filter and again to clear it.

When matches span multiple function groups, use **↑** and **↓** beside the filter to step across groups and pages. **Callers** previews the path and **Next level** locates the statement. A direct recursive call reveals its source line without adding a level to the path.

For a direct jump, press `Shift+Enter` in the filter or at a call site. **Callers** takes you to the caller. **Next level** enters a resolved callee.

In **By function**, clear a temporary search with × or `Esc` in the filter. The list restores expanded call sites and scroll position when available. A new selection takes priority. Switch between **By function** and **Source order** and return to the expanded list at its previous scroll position. If you select another call, the list follows it.

When the direct callers list has a file filter, click a filename to **Show only this file**. Click the filename marked ↶ to **Show all files** and return to your expanded list. After opening **Trace to entry** or **Async sources**, choose **Back to callers** to restore the file filter, expanded call sites and scroll position. In **Callers** or **Next level**, click ↶ to remove the last filter term and return to the previous reading position.

With more than 24 calls in one group, drag the slider beside the count to preview the rank, line, column and call expression. Release to select that call or press `Esc` while dragging to cancel. **Callers** updates the incoming path while keeping the current function. **Next level** takes you to the call statement.

In **Callers**, select a call site or use `↑` and `↓`. The path bar and highlight update while your expanded callers and filters stay in place. **Up one level** returns to the last selected column, even for multiple calls on one line.

**Callers** shows a file selector when direct calls span at least two files and there are at least 4 callers or 10 call sites. Files with more call sites come first. Use the directory to distinguish files with the same name. You can filter by both file and text. If the selected call disappears, choose **Show selected call** to reveal it temporarily. Choose **Back to results** or press `Esc` to restore the caller file, keywords, expanded calls and scroll position. The file filter leaves **Trace to entry** and **Async sources** unchanged.

When a group has several calls, use **↑** and **↓** beside its name to follow them in source order. With no site selected, **↓** starts at the first one. With focus on a call site, press `↑` or `↓` to step through the group and `Home` or `End` to reach either end. After filtering, navigation stays within matching sites in that group. Locating a call in the flowchart expands only the blocks needed to reveal it.

**Read calls in source order.** When **Next level** lists several functions, switch between **By function** and **Source order** without losing the query or selected call site. Even if `sample(1); check(); sample(2);` appears on one line, **Source order** lists all three calls by line and column. Select a row to locate that call. Use `↑` and `↓` to move across functions or `Home` and `End` to reach either end. Choose **→** on the right to enter a confirmed callee. A **?** marks an unresolved target. Hover over the row to see why. The list shows source positions. Runtime order depends on the branches taken.

After filtering **Next level**, choose **→** on a match in **Source order**. In **By function**, select a call site and then the function name. Choose **Up one level** to restore the filter and ordering with focus on the original call site. If you expanded several pages with **More sites**, you can continue reading up to 3 pages (72 sites) around that call. In **By function**, adjacent groups stay in order so you can continue with `↑` or `↓`. In source order, in a paged group or after scrolling, this works even with an empty search field. Choose **Next level** again to close the list, then **Back to position** to resume reading the callee. Opening the list manually starts with an empty filter.

Open **Callers** or **Next level**. When space allows, the call sites appear on the left and the flowchart on the right. Select the layout icon in the list header to move the list above the flowchart. Select it again to restore the side-by-side layout. Narrow panes stack the views automatically.

Opening a list closes the previous one. Press `Esc` in the filter box to clear the text and keep the selected file and call. Press `Esc` with the box empty or select the same list button again to close the list.

Select a flowchart statement containing an external call, an unexpanded macro or a concurrency API. Choose **Look up API · symbol name** in the details to look up that symbol beside the flowchart without losing your place.

**Walk the current path.** Suppose you followed `main → commit_config → save_config` to `++writes;` and want to inspect the two calls on that path. You can leave your position unpinned.

1. Choose **Call path 3**. The number counts the three functions. The vertical list shows them in order, with the file, line, column and any known conditions for each selected call site.
2. Select `storage.c:8:9` to see where `commit_config` calls `save_config`. Choose **Previous call** to see where `main` calls `commit_config` at `main.c:18:9`. Open **Call path 3** again. Even in `main`, you can see the full path and jump to any call site. For now, press `Esc` to close the list.
3. Choose **Next call** to return to `storage.c:8:9`. Choose **Back to position** to resume reading at `++writes;`. Studio restores the editor position, zoom and pan. The comparison pane stays closed.

With a valid path selected, choose **Up one level** to start at the immediate caller. You can also start at a specific call by selecting an earlier function or a line number on the path bar. Selecting the last function name still opens its entry. **Previous call** and **Next call** follow the call sites on the static path. To follow the arrows between statements within a function, use **Previous step** and **Next step**.

To find which entry points can call the current function synchronously, open **Callers** and choose **Trace to entry**. Only then does Studio search for known bindings such as `main`, thread entry functions, interrupt handlers and work handlers. The distance beside each entry is the fewest calls needed to reach the target.

**See where entries meet.** When Studio finds at least two bound entry functions, choose **Entry map**. Read down from each entry to the current target along the shortest paths. Choose **Entry list** to switch back. Both views use the same trace results.

Suppose `main` and the work handler `save_work_fn` both reach `save_config` through the call in `commit_config` at `storage.c L8:9`. Paths merge only where every remaining call site matches. “2 entries” at the junction means two entry functions on the current filtered page use that section. Each page holds up to 24 entries. Call frequency requires runtime measurement. The work handler is a separate entry. The map omits the asynchronous submission.

- Hover over an entry or focus it with the keyboard to highlight its path to the target. Select the entry name to use that path and keep the target and viewport in place.
- Choose **Show 6 calls** to inspect the intermediate steps, then **Collapse 6 calls** to return to the overview. The number depends on the path. While the map stays open, it remembers expanded chains on the last four pages as you page or filter.
- Enter `helpers.c phase4` in the entry list or map to find entries that pass through `phase4` in that file. The map expands and highlights the matching call. All terms must match one entry or call site. Add a line and column to narrow the results. Pending routes are searchable by entry details only.
- The search box stays at the top of the map. Use the arrows or press `F3` and `Shift+F3` to move across pages. The count beside the page number covers visible matches on that page, counting each shared call once. Press `Enter` to focus the source link and press it again to open the file.
- **Entry list** and **Entry map** share a filter and remember separate scroll positions. The list keeps loaded entries. The map restores the page, expanded chains and current match. Changing the filter starts at the top.
- Select the entry count at a junction to collapse its callers and keep the shared path below in view. Select it again to restore the expanded calls. A collapsed group with matches counts as one stop on the page. Press `F3` to find the group and expand it there.
- When the entry map has at least three pages, drag the slider to preview the range and the first and last entry names. Release to change pages or press `Esc` to cancel the preview. With the slider focused, use the arrow keys to move one page at a time.
- Select a file, line and column to start a walkthrough. On a shared section, the walkthrough follows only the known path from that call to the target, leaving the entry unspecified. Choose **Back to entry map** to return to the target statement and call site with the same filter, page and expanded segments. Trace the entries again if the build information has changed.
- For equally short paths or multiple call sites, select the entry under **Needs confirmation · Choose call site**, then choose by line and column. Use **Change entry** or **Previous choice** to try another route.

In **Choose call site** or **Compare paths**, filter by function, argument, condition, file and source position together. For example, `emit READY_OFF L3` finds calls to `emit` containing `READY_OFF` on line 3. For multiple calls on that line, use `L3:34` to specify a column.

In a searchable entry or call list, choose **Show selected entry** or **Show selected call** to reveal the item used by the current path. Choose **Back to list** to restore your filter, expanded results and scroll position.

In narrow panes, each level of the call path occupies a row. The call site is on the left and the called function on the right. Choose **… N levels** to show intermediate calls. Choose **Collapse levels** or press `Esc` in the path bar to fold them again. Your filter and expanded results below stay in place.

Open **Call path** to search a path with eight or more levels. Combine function, file, condition, level or source position, for example `#24 main.c` or `L12:3`. Use `Enter` and `Shift+Enter` to move between matches. The full path stays in order until you choose a call site to follow. Press `Esc` to clear the search and restore your scroll position.

Press `Ctrl+Enter` (`⌘+Enter` on macOS) in the search box to follow the matched call. Reopen the path on the same side to resume at that match with your query intact. Clearing the search or rebuilding the index clears this position.

When several calls match, use the arrows beside **Match** in the walkthrough bar to jump between them. Hover to preview the destination and source coordinates. **Previous call** and **Next call** still move one level at a time. The target function has no outgoing call on this path, so it counts only in the path search results.

When you step onto a call outside the matches, **Match** shows a dash. Its arrows jump to the nearest matching call in each direction. Reopen **Call path** to see the same search at the current level.

With at least three matching calls, select the **Match** count to jump to one directly. Each row shows its original level, caller, callee and source position. Use `↑`, `↓`, `Home` or `End` to move, `Enter` to open and `Esc` to cancel.

In a narrow split, the trail shows the direct caller, call site and current function on one line as you step through calls. Select **…** and its count to reveal earlier levels. Choose **Collapse levels** or press `Esc` in the trail to restore the compact view without losing your place.

**Compare paths from one entry.** If `main` can also call `save_config` directly, choose a path on the row for `main` in the entry list.

- Select the entry name `main` to follow the shortest path, `main → save_config`. If several paths tie for shortest, choose the call site.
- Choose **Compare paths** beside the entry to explore `main → commit_config → save_config`. The direct call is marked “Direct”. The route through `commit_config` shows “Min. 2 calls”, including this call. Each fork lists only calls that can reach the target. Each call site gets its own row with a line and column and any known condition. After choosing `commit_config`, use the line and column to distinguish the initial call from a retry.

Studio fills in unambiguous steps and pauses at the next fork. If only one path is available for comparison, check the preview and choose **Use path**. Select **Change entry** to pick another starting point, **Previous choice** to revisit a fork, or **Direct callers** to return to the regular list. Press `Esc` to cancel. Applying a path leaves the flowchart and editor in place. Choose **Up one level** to visit the selected call site.

If you filter the call sites and load several batches while tracing an entry, **Previous choice** restores that level’s filter, visible results and selected line and column. **Change entry** returns to the entry you selected. Closing and reopening the trace starts with the first batch.

Tracing uses the current index and build information from functions already analyzed. It does not verify every build condition in the project. Studio excludes calls known to be compiled out and flags paths with uncertain conditions. To avoid recursion, path comparison skips functions already on the path. If the search stops at a limit, the list may be incomplete. Synchronous paths exclude asynchronous wakeups. A function with no known callers still needs an entry binding to appear here.

**Pin a reading position.** Follow `main → save_config` and select a statement or edge in the flowchart. Open **Pinned** on the path bar and choose **Pin current position**. You can pin several paths or save positions in different target functions.

- The number beside **Pinned** counts saved positions. Select a row to return to it. In a long list, filter by function name, file path or line and column. While the index stays the same, Studio restores the exact call site, the selected statement or edge, callees expanded inline, collapsed conditional blocks, zoom and pan.
- After adjusting the canvas, choose **Update current position** to update the existing pin if the path and selection are unchanged. Choose **Unpin** on a row to remove just that position.

**Compare two paths.** Follow `main → commit_config → save_config`, open **Pinned** and choose **Compare** beside the position you saved. You can leave the current path unpinned. The paths split at `main` and meet again at `save_config`. Each shared function appears once. The **Current** and **Pinned** columns show the call sites and any known conditions along each path. When the paths match, you can compare the selected statements or edges.

- Choose **Back to list** or press `Esc` in the comparison pane to leave the chart, editor position and navigation history unchanged. Press `Esc` again to close the **Pinned** list.
- Choose **Restore position** to resume reading at the pin.

**Walk between two paths.** Select a line and column in the comparison to open the caller at that call site. Columns distinguish calls on the same line. The walkthrough bar shows the path and the call number. Choose **Call path** to see the entire path on the current side of the comparison.

1. For example, select `storage.c:8:9` under **Current** to see where `commit_config` calls `save_config`. The bar shows “Original 2/2”. After reading nearby code, choose `L8:9 → save_config` on the bar to find the call again.
2. Choose **Previous call** to go to `main.c:18:9`, where `main` calls `commit_config`. Choose **Switch branch** to visit the direct call at `main.c:20:9`. The bar shows “Pinned 1/1”. **Switch branch** appears only when the two paths use different call sites in the same caller.
3. Switch back to the original path and choose **Next call** to reach `storage.c:8:9` again. Choose **Back to comparison** to restore the original chart, editor position and both paths. The comparison marks the last call you visited. To stay at the current site, choose **×** (**End walkthrough**) on the bar.

Studio keeps the walkthrough in memory. It ends when you refresh the index, switch applications or unpin the position being compared.

After the index refreshes, Studio checks source files, function signatures and call sites by line and column. If the current browsing path no longer matches uniquely, Studio infers it again. Pins marked “Path unavailable” cannot be compared or opened. You can still open pins marked “New index. Locate by source.” If Studio cannot verify the original statement or edge, it takes you to the verified target function’s entry. Expand callees again as needed.

Pins stay in memory for the current application in this Studio session. Closing the Studio page or switching applications clears the list.

**Move between a work submission and its handler.** For example, `K_WORK_DEFINE(save_work, save_work_fn)` registers the handler for a work item. The interrupt handler `key_isr` calls `k_work_submit(&save_work)` to request execution. When invoked, `save_work_fn` calls `commit_config`.

- To find who submitted the work, start with a path whose first function is a known work handler, such as `save_work_fn → commit_config`. Open **Callers** and choose **Async sources**. Each work item lists its registration and the sites that submit or schedule it. Select a submission to visit the call in `key_isr`. Choose **Return to handler path** to resume the original path.
- To find the handler from the submitting function, open **Next level** and choose **Open handler** at the submission site. Studio starts a separate path at `save_work_fn`. Choose **Return to submission** to revisit that statement.

For regular, delayable and user work items, choose one registration method, either a macro or dynamic initialization. For example, `k_work_init(&save_work, save_work_fn)` initializes a regular work item. Studio links only named work items at file scope that it can identify statically. It skips repeated bindings and ambiguous objects or handlers. In `k_work_submit_to_queue(&queue, &save_work)`, the work item is the second argument.

“No confirmed submission site” means Studio could verify only the registration. Submitting work does not make the submitter a synchronous caller of the handler. To check whether the handler runs and on which thread, set a breakpoint in it and inspect the debugger’s thread information.

Choose **Hide call relationships** to focus on the flowchart and **Show call relationships** to restore the path. Use **Relationships** to explore connections across modules or **Call graph** to compare incoming and outgoing calls. The path comes from static analysis. To check which calls actually led here, pause the debugger and open **Call stack**.

Follow the true and false arms of `if (value)` to their statements and common successor. Loops show their bodies and return paths, including an empty `while (1);`. A dashed `goto` edge leads to the named label in the same function. Statements unreachable from the entry are marked on the canvas.

Follow one color from a decision through the statements on that branch. The connecting lines, bends and arrowheads share its color. At a join, the outgoing line returns to the color of the enclosing path. The Yes and No labels and the loop arrows show which way to follow.

Read down from the rounded entry. Rectangles show processing, parallelograms show input and output, and double-sided rectangles show subroutine calls. A decision diamond labels its exits Yes and No. At an error check, follow the continuing path straight down or follow the side branch to its handler and early return. When a function has two to four reachable value returns, the canvas tries to align their values in one row with a shared line to the exit. Select a short branch to inspect its return statement, or select a junction or the shared line to compare the exit paths. With more returns, or where the row would introduce crossings, an early return can terminate locally. Select **Function exit** to see the other exit paths. Two branches that continue meet at their next shared step.

A bare `return;` ends its branch at the source statement. Open **Entry and exit checks** to inspect the entry, explicit returns, fallthrough, loops and unreachable statements in source order. Select a result to locate it on the canvas and in source. When a matching build command is available, Studio checks the translation unit with its GCC or Clang compiler, language standard and headers. Compiler errors in the current function link to source. The panel also identifies missing build commands and constructs that cannot be modeled.

**Check conditional branches with LLVM.** After [switching to SDK LLVM](cmake-integration.en.md) and reconfiguring, find the current file in the local project’s `compile_commands.json`. If it matches a single supported Clang command, Studio can check C/C++ branches using that command’s target architecture and generated `autoconf.h`. The standard `clang_compiler_rt.cfg` only selects the runtime library for linking. If the file contains other options, Studio skips this compiler check.

Select **Next step** to follow an arrow. At a decision or loop, choose a path from the branches and line numbers in the toolbar. You can also select an arrow and use **Next step** to reach its destination. **Previous step** retraces the path you took, including the branch you followed into a merge.

With the branch list open, hover over a choice or use the arrow keys to preview its line and destination on the canvas. Use `Home` and `End` for the first and last choices. Click or press `Enter` to take a step. Press `Esc` to cancel and keep your editor and canvas positions.

If there are more than eight choices, the list shows eight per page. Filter by branch, statement, file or line number such as `L118`. Press `↓` to enter the list and `Page Up` or `Page Down` to change pages. Branches that share a block may appear together as `case 1, 2` in the diagram. Each remains selectable in the list.

Return to a decision and select **Next step**. **Last path** marks the branch you followed in the diagram. Clear the branch filter to see that page and compare nearby choices. Line and column numbers match exactly. For example, `L3` selects only line 3 and `L33:12` selects column 12 on line 33. The marker records your navigation in the diagram.

Choosing a target statement on an executable path in the details below also records that branch. At a merge, **Previous step** takes you back to the source you just followed. Back at the decision, the relationship list also marks the last path. If that branch is on another page or hidden by a filter, select **↩ Last path** to preview it. Choose the statement to advance. If locating it cleared your search, select **↶ Restore filter** to return to your results.

At a merge or shared exit, **Previous step** marks the incoming path you took. At a bare `return;`, **Current exit** marks that statement. If the marked row is on another page or filtered out, click **↩** to find it, then **↶ Restore filter** to return to your list.

After taking a branch and moving at least one more step, click **↶ Branch** with the line number to return to that decision. **Next step** highlights the choice from that visit. Each loop iteration keeps its own choice. Selecting another node manually clears this trail.

When at least two steps follow a single path, click **⇥ L28** to go to the line shown on the button. Hover to preview the statement. The shortcut stops at a decision, jump or expanded call. **Previous step** still goes back one statement at a time. This also works in UML activity diagrams.

When the branch or relationship list spans three or more pages, drag the slider to preview a page. Branches show the range of choices. Relationships show source locations. Release to change pages or press `Esc` to cancel. Select a branch on the new page to follow that path. When you change the filter, the list keeps the branch or relationship you were inspecting in view if it still matches.

To compare `switch` branches, enter `case 3` to exclude `case 30`. Once the filter narrows the list, choose **Nearby** to see the original branch order. With multiple matches, click ↑ or ↓ or press `Shift+F3` or `F3` to cycle through matching paths. Choose **Match only** to return to the result page containing the current match. Click a branch or press `Enter` to follow it. **Match** identifies the search result and **Last path** identifies the branch you took. Both the picker and the relationships below the canvas accept inclusive ranges such as `L20-40`, `L8:3-14` and `L8:3-L10:15`. They use the start of each statement. When editing a line range, you can finish typing to restore the inspected branch if it still matches, even if the partial range had no results.

When the details below the canvas show more than eight relationships or exits, enter a file and position such as `main.c L118:13` in **Filter relationships, files or lines**. Press `Enter` to open a single match or `Esc` to clear the filter. As you move between nodes in the same diagram, the last eight lists retain their filters and page numbers.

Hover over a relationship to highlight its visible wire and adjacent node. In a long list, preview with `↑` and `↓` or cycle across pages with `F3` and `Shift+F3`. The canvas and editor stay in place. Press `Enter` to open the focused item. Press `Esc` to return to the filter and again to clear it. The row stays highlighted in the full list. Open the branch list with **Next step**. Hover over a branch or a relationship below the diagram to highlight the same path on the other side if it is on the current page. Each list keeps its own filter.

After clearing the search in the branch picker or relationship details, choose **↶ Restore filter** to return to the previous results page and scroll position. This also restores **Nearby** mode and its highlighted match. Each list remembers one cleared filter. Typing a new query removes that restore option.

Use **Fill editor pane** to enlarge the canvas while reading the source alongside it. Select **Restore canvas** or press Esc to return to the original layout. The **Center current selection** icon restores 100% zoom and centers the selected node or edge. With no selection it returns to the entry. **Reading size** goes directly to the entry.

Click ▸ on a call to open its callee at that occurrence, including functions defined in other files. Two occurrences of the same function expand independently. Click ▾ on a condition or loop to fold its block, or click the statement count to restore it. A recursive call has a ↩ button leading to its existing entry. Select a library call to see its archive in the details.

The screenshot below uses an earlier layout to illustrate two `printf` calls. The call on line 12 prints the board name and the call on line 14 prints a variable. Double-click a statement or label to open its source. “No explicit else” and “No default” describe the branches present in the source.

![Two printf calls in the application design, with the second selected beside line 14 in the editor](media/studio-application-design.png)

When two calls belong to the `if (value)` and `else` arms, the panorama shows one condition with True and False edges leading to the respective call sites. Double-click the condition to open its source line. Directives such as `#if` and `#ifdef` appear as compile-time conditions. Call sites also identify recognized argument macros such as `CONFIG_BOARD_TARGET`.

Select the build directory you want to inspect. The studio tries to replay preprocessing with the compiler command for that source file. Statements included in this build use normal ink. Excluded statements, their arrows and any callees expanded at those sites appear faded and still open their source. Select a directive to see how the studio resolved it. For example, a macro defined as `0` makes `#ifdef FEATURE` true and `#if FEATURE` false.

Changing builds or regenerating the configuration updates the diagram. If only configuration evidence is available, the details show “Build configuration”. If a header or expression cannot be resolved, the diamond reads “Build condition unknown” and both arms retain their normal tone. Determining which arm of a runtime `if` actually ran requires debugger or coverage data.

When the built-in GDB debugger pauses the current application's build, open the paused function in the application panorama or the function flowchart. If the stopped thread's top frame identifies a single statement, “Debugger paused” and its line number appear above that node. The marker follows stepping and clears on resume or session end. Selecting another statement keeps the actual pause location. The chart omits the marker when several statements share the line, the source has changed or the debugger is using a different build image.

Choose **Full build** to see the build's module dependency matrix. Find the source module on the left and follow its row to the target module. Numbers count static relationship sites in that direction. Diagonal cells count sites within the same module. Click a number to inspect the symbols and source locations, or double-click the module name to explore it.

In the pictured `mps2/an386` build, the **Kernel services → Device drivers** cell contains four sites. Click **4**, then open the first source location. The editor shows `z_early_rand_get` calling `entropy_get_default_device()` on line 497 of `kernel/init.c`.

![One of four kernel-to-driver relationships open beside its call site](media/studio-panorama-modules.png)

The file search box focuses a file by name or path. The function search box locates functions by name. From the focused graph, follow arrows into functions, tasks and interrupt handlers in other files. Hover for the symbol type and source location. Click a node or edge to pin its details. A selected edge animates in the direction of the relationship. Right-click to locate either endpoint or open the source.

On the relationship canvases, the wheel pans vertically, Shift-wheel pans horizontally and Ctrl-wheel zooms around the pointer. Drag the background to pan freely. The **Center current selection** icon centers the current selection at 100% and **Locate file** returns to the current file. With focus in the graph, use Alt-Left and Alt-Right to move back and forward.

The **Concurrency overlay** adds IRQ registrations, handlers, kernel objects and task entries. Select an IRQ to follow resolved calls, queue transfers or work submissions. **Concurrency** lists registration sites, repeated vectors and interrupt lines belonging to enabled devices. Conditional compilation, dynamic registrations and shared interrupts affect whether a repeated number is an actual conflict. Devicetree IRQs come from the matched build image. Unresolved numbers retain their source expressions.

![IRQ 18 selected with its queue-to-task handoff and both interrupt registration sites](media/studio-project-panorama.png)

1. Open **Programming Studio → Call graph** and choose `main`. In **Callees**, each source call site has its own card and arrow. In the example below, the `printf` on line 12 prints the board name and the one on line 14 prints a variable. The two cards show their arguments in source order. Click an arrow to pin that occurrence, then click its line number or double-click its card to open the expression. Column numbers distinguish calls on the same line. Switch to **Callers** to inspect each incoming call site, or use its context menu to follow the call chain in either direction. **Control flow** shows statements, decisions, loops and returns.
2. Type a filename, part of a path or a few letters in sequence in the search box. Select a result by path, or enter an application-relative, workspace-relative or absolute path and press Enter. If two files match the exact path, pick the intended result. Open `prj.conf`, devicetree files and build scripts here as well. The call graph remains available.
3. Select **Current file → Call sites** to group calls in the open C/C++ file by caller and target. Each occurrence keeps its own arguments and source location. Click an expression to open it in the native editor. Move the caret back to that expression to highlight its call site. **Find definition** or **Go to definition** queries the workspace language service when needed. Unsaved edits update the diagram. An incomplete edit retains the last valid result.
4. Switch to **Concurrency** and choose a queue, semaphore or mutex. Select the object to inspect its declaration. Accesses in the same function that share a direction and compilation state use one card and one edge. A `×2` badge indicates two sites. Reads and writes appear in separate lanes. Select a card or edge, then choose a line and column under **Access sites** or use **Previous** and **Next**. Moving the editor cursor to a call also selects that site. For an API call such as `k_msgq_put` or `k_sem_take`, choose **Look up API** to open the manual beside the diagram.
   In **Entries at this site**, select a thread or IRQ to preview its shortest static call path to the access. Click a path step to open the source. Switching between entries that share a handler preserves your branch choice. Select the same entry again to close the path.
   To inspect two accesses together, choose **Compare accesses** or right-click another card or wire and choose **Compare with current access**. For example, select a semaphore give, filter by **Take**, then use **Previous comparison** and **Next comparison**. Inspect entry paths independently on each side. The panels stack in narrow views. Select the line and column or the last step on the comparison side to swap the two sites and open the source. Choose **End comparison** to close it. Static paths cannot tell which give satisfied a particular take at runtime.

   If two known entries can reach the same `k_sem_give` site, choose **Compare entries**. Keep the current entry on one side and choose a thread or IRQ on the other. Compare the two shortest static call paths and their shared functions. **Swap entries** retains each side’s selected call site. Choose **End entry comparison** or press `Esc` to close. These paths show reachability. Check execution order at runtime.

   When more than six entries use several handlers and some share one, choose **By handler**. Each number counts all registrations for that function. Definition locations distinguish functions with the same name. Combine this filter with text or thread and IRQ filters. The path changes only when you choose a registration. Press `Esc` in the filter bar to clear the filters.

   In **Entries at this site**, each side of a comparison remembers its page independently. Switch handlers or entry types and back to revisit the same registrations. Changing the search text takes you to the first page.

   When at least seven other accesses are available, select **Choose comparison site**. Choose an operation, then combine function, API, file, location and entry terms with spaces. For example, `collect IRQ 7 L101` finds line 101 reachable through direct calls from interrupt 7 and excludes interrupt 70. Each page lists six sites. With three or more pages, drag **Jump to comparison site page** to preview the first and last sites. Release to change pages. Returning to a recent search restores its draft page. Selecting one updates only the comparison side, keeping the current path and editor position. In the search box, press `↓` to focus the first result or `Enter` to choose it. Press `Esc` to clear the search, then again to close it.

   In **Access overview** or **Choose comparison site**, enter `K_FOREVER ready L3-4` to match arguments and branch conditions on lines 3 and 4. Specify a column such as `L3:25` to distinguish calls on the same line. Hover to see the full condition.

   If a function accesses the same object more than 12 times in one direction, drag the slider to preview the source position, arguments and branch condition. Release it and choose **Compare with current** to keep your place in the editor. Choose **Open** or press `Enter` on the slider to visit the source. Select **Back to current** or press `Esc` to cancel the preview.

   In a narrow split, click the two source positions to show the access controls. Click again or press `Esc` to collapse them. With the summary focused, use `←` and `→` to switch comparison sites while keeping both sets of entry points and conditions in view.

   After you select a result, **Previous comparison** and **Next comparison** visit only matching accesses. **Choose comparison site** reopens on the current page. If multiple entries reach the same access, check the entry name and registration location. After paging or filtering, choose **Locate selected comparison site** to check your selection. Choose **Back to results** or press `Esc` to return to the previous results page. Editing the query and closing without choosing a result keeps the prior filter. **Clear filter** preserves both positions. Changing the operation also clears the filter.

   Choose **Swap accesses** to switch the two access sites and their paths. Swap them back immediately to restore the original filter, page and positions.

   Choose **Locate in graph** on either side to view that access at 100%. Both cards appear together if they fit. Select **Current**, **Shared object** or **Compare** below the graph to move between the access sites and their shared object. Arrows show the direction of access. A plain line means the direction is unknown. The three controls stack vertically in a narrow pane. Choose **Back to comparison** or press `Esc` in the graph to restore the previous zoom, position and focus.

   When two paths diverge at different calls in a shared function, choose **Locate in paths** beside the split. Use **Show comparison** and **Show current** to compare source positions, including two calls on the same line. Choose **Back to split** or press `Esc` on the switch controls to return to the summary.

   If both accesses originate in the same thread or interrupt, choose the coordinates after **Selected static paths diverge at** to locate the first split in both paths. You can compare the two sites even if the paths never share another function. Under **Shared callees**, click **◎** beside **Current call site** or **Comparison call site** to trace that side upstream to the split. Click the call site name to open the source. If the paths continue together, choose **Next shared call** to follow the selected side. Choose **Back to incoming calls** to compare the original entry sites.

   In **Compare accesses**, revisit up to 16 recent comparison sites with their entry, filters, page and path intact. A new thread or interrupt filter takes precedence. Ending the comparison clears these choices.

   Switch between a thread and an interrupt at the same access site, then switch back to return to the exact call line and column. Each side remembers choices for up to 16 recent handlers. Registrations of the same handler share its path.

   When a function has several call sites, use the arrows in `‹ 17/48 ›` to step through them in source order. Select the number to choose a line and column. With focus on these controls, press `←` or `→` to step, or `Home` or `End` to jump to the first or last site. At a new branch, choose the call site to continue.

   To distinguish `post(TX)` from `post(RX)` on the same line, compare the arguments and nearest branch. Hover to see outer conditions. In long lists, combine an argument, condition and source location in the filter, such as `RX ready L12:3`.

   While choosing a replacement call site, swap sides to move each filter and page with its path. With three or more pages, drag **Jump to call site page** to preview the first and last results on a page. Release to go there. Choose **Previous call** to review your last choice, then **Back to results** or `Esc` to restore the filter and page. The editor moves when you confirm a new call site.

   To see where the paths first diverge, choose **Shared entries** and select a thread or IRQ to trace its paths to both accesses. Each registration has its own entry even when several threads or IRQs share a handler. If there are several possible calls, select a line and column on each side to highlight the first difference. Selecting an entry under **Current only** or **Comparison only** updates just that side. If either entry is unresolved, Studio cannot tell whether the two sites share an entry.

   If the entry selected on one side can also reach the other access, choose **Use current entry for both** or **Use comparison entry for both**. The editor stays in place. Matching calls before the first difference appear once under **Shared path**. Select a step to open its source. Choose **Expand both paths** to see any omitted steps and use **Change** to select a different call site on either side. Choose **Merge shared path** to collapse them again.

   When **Choose call site** offers more than six matches, it shows six per page. Combine function, file, line and column to narrow the list, for example `dispatch fork.c L101:15`. In the search box, press `↓` to focus the first match on the page, `Enter` to select it directly or `Esc` to clear the query. If the exact call selected on the other path is also a valid next step here, choose **Use current call** or **Use comparison call**. Both entries and access sites stay in place. A matching function name alone is insufficient.

   When two confirmed static paths reach the same function at different call sites, **Shared callees** lists these functions in the order they appear on the current side. Choose **Definition**, **Current call site** or **Comparison call site** to inspect the source. Dashed outlines mark both calls. For multiple matches, use `←` and `→` within this row to switch functions, or `Home` and `End` to reach either end. The paths can start at different entries. Check execution order in the debugger.

   When both entries use the same handler, **Shared handler** shows each registration separately. Follow **Shared calls** to **Paths diverge** to see where each path goes next. Click a source position to open it and keep both selections. For more than three shared calls, select **… +N** to see the intervening calls, six per page. Press `Esc` in the expanded list to collapse it.

   **Shared entries**, **Current only** and **Comparison only** each remember the search, type, handler and page. Use **Locate current entry**, **Locate comparison entry** or **Locate shared entry** to reveal a hidden selection and keep compatible filters. Only selecting a different row changes the path.

   Use **Previous comparison** or **Next comparison** to revisit a recent pair of sources with its entry group, filters and page. **Swap accesses** keeps each side’s filters with its registrations and preserves the shared group. Ending the comparison clears this history.

   When filtered origins, entries, comparison groups or IRQ bindings span at least three pages, drag the slider to preview the first and last registrations. Release to update the list or press `Esc` to cancel. Paging keeps the call path and source position in place.

   After locating a selected origin, entry or IRQ, choose **Back to results** to restore the text filter, type, handler and page. One click restores the original results even after locating both sides of a comparison.

   For an expanded segment with more than six calls, combine a callee, argument, file or location, such as `stage_1 L7:22`. With three or more pages, drag **Jump to shared call page** to preview a page and release to go there.

   In **Shared callees**, use **Previous** and **Next** or `←` and `→` to revisit a segment with its expansion state, filter and page restored. The comparison keeps the last 4 paged segments for that pair of paths.

   When a shared segment has more than 12 calls to navigate, drag **Jump to shared call** to preview a function name and its position. Release to move both sides together or press `Esc` to cancel the preview. If you started from filtered results, positions count only matching calls.

If both entries access the same statement, choose **Locate access site** beside **Same access site** to mark it in both paths. Choose **Previous shared call** to trace back, or open the source from the line and column.

In the shared path summary, click a function name to open its source or **◎** to locate the call in both paths. You can also do this for the first and last calls of a collapsed segment. Choose **Back to summary** to restore your filter and selection. If the call you just inspected is inside the collapsed section, the `… +N` control shows the function, line and column. Click it to open the page containing that call.

When both paths call the same function, compare the arguments and nearest branch conditions under **Shared callees**. For example, `update(11)` and `update(22)` may occur on opposite sides of a decision. Hover for the full condition or select a call site to open its source. For paths with a shared entry, choose **Current** or **Comparison** at the first split to locate that side directly. Returning to the summary restores focus to that side.

If the two paths meet and split several times, use the arrows beside the shared segment number to visit the last call of the previous or next segment on the same side. Hover for the function, arguments and source location. **Back to summary** returns to the segment you just inspected with the filter intact.

With at least three shared callee groups, drag **Jump to shared callee** to preview the definition location and the ends of the segment. Release to switch. Each segment keeps its filter when you return. After using **◎** to locate a filtered call in the paths, select **Back to shared calls** and clear the filter to see that call in context.

   Click ◎ **Locate in paths** to highlight the call on both sides. Switch sides with **Show comparison** and **Show current**. Choose **Back to shared calls** or press `Esc` to restore the collapsed paths and filtered page.

   Use the left and right arrows to follow shared calls across filtered pages. Returning selects the last call you viewed. Choose **Show split** to see where the paths diverge. Choose **Back to call** or press `Esc` to resume at the shared call.

   At a split, choose **Locate rejoin** to compare the next calls that enter the same function. At the rejoin, choose **Locate access sites** to compare the final accesses to the object. Choose **Back to rejoin**, then **Back to split**, or press `Esc` once per step. If the paths stay separate, go directly from the split to the accesses. Returning keeps the same side selected and the same segments collapsed.

   **Show comparison** and **Show current** preview the caller, arguments, nearest condition and source position on the other path. Hover for the full path and conditions. A shared call site appears only once.

   When both paths start at the same entry, click `… +N` on the shared path to filter the hidden calls. Click ◎ to locate the call in both columns. At the split, choose **Previous shared call** to retrace both paths. Step through the calls with the left and right arrows. Choose **Back to summary** to restore the collapsed view. Press `Enter` or `↓` to focus a result. Click to open its source. In the search field, press `Esc` to clear the filter and return to the original page, then press it again to collapse the segment.

   When paths merge and share more than 6 consecutive call sites, both columns show the first and last calls of that run. Choose **Expand shared calls** on either side to show the intermediate calls in both columns and locate the corresponding segment below. `+7` means 7 hidden calls. Press `Esc` inside the expanded segment or choose **Collapse shared calls** to return to the compact view.

   Select **Change** to revisit the previous call and choose a different upstream path. Later choices that remain reachable after the paths merge are retained. Choose again at any new fork. Select **Cancel change** or press `Esc` to restore the original path. If the search field contains text, the first `Esc` clears it.

   Under **Access origins**, select a resolved thread, interrupt or `main`. If the index contains multiple objects, select **All objects at this entry** to see direct and indirect access sites grouped by object. Filter by keyword and operation. Moving between objects keeps the original registration. Click again to show only the current object. Use a debug trace to check execution order.

   With more than six IRQ bindings, combine filters across pages, for example `IRQ 7 timer L42:3`. Select an IRQ to locate it in the diagram, the line and column to see the registration, or a resolved handler to view its definition. Choose **Back to IRQ list** to return. Use **Repeated IRQs only** to find repeated numbers. Check interrupt sharing and conditional compilation before concluding that registrations conflict.

   In **Threads and entries**, search by thread name, entry function or registration location. Click the thread name to see the registration, or **Trace** to view reachable objects and access sites. Trace appears only when the entry resolves uniquely and direct calls lead to an indexed access. Choose **Back to threads** to restore the filter, expansion and focus.

   After tracing an entry, choose **All objects at this entry**. When several objects match, use **Switch object** or its adjacent arrows to jump to another object. Switching back restores the access site and call branch last viewed for this entry. If the filter excludes that site, the first match is shown. The object order is for navigation and does not indicate execution order.

   Select an access site in the concurrency diagram. Under **Entries at this site**, choose a registration and call path, then select **Follow this entry**. The overview clears keyword and operation filters and locates the exact line and column. You can follow either side of a comparison. Choose **Back to original site** to restore the filters, paths and canvas position. Only the latest return point is kept. Reindexing clears it.

   For long lists, filter each side independently by thread, IRQ, handler, file or registration location. Groups such as **Shared entries** have their own filters. For example, `IRQ 7 dispatch` finds IRQ 7 handled by `dispatch` and excludes IRQ 70. Press `Enter` to select the first match or `Esc` to clear the group filters.
5. Open **Access overview**. When a filter hides your selection, **First match** previews the first result. Broaden the filter to restore the original branch and any unfinished changes to the path. Combine an object, API, function, file or line and column with spaces, as in `k_msgq_put main.c`. Filter by direction and select a result. Use **Previous match** and **Next match** or press `↑` and `↓` in the overview to move across pages and objects. The diagram and source follow each match. Navigation stops at either end. Choose **Current only** to limit matches to the selected object. **Previous** and **Next** under **Access sites** stay within one group. `Alt+←` and `Alt+→` restore the query, direction, object scope and **Threads and entries** filters.

   With three or more pages, drag the slider to preview the first and last objects and source positions on each page. Release to change pages or press `Esc` to cancel the preview. Choose **Locate current access** to return to the original row with the selected path and pending edits intact.
6. Open **Access origins** to see the selected object’s handlers and accessing functions for each thread or IRQ entry. **Access sites** counts distinct source locations by direction. A site can belong to several entries. Unidentified sites appear under **Unresolved entry**. To narrow a long list, choose an origin type and search by API, thread, function, file or registration line such as `L40`. For example, try `k_sem_take reader` to trace a call from `reader` to `k_sem_take`. **Locate selected origin** reveals a selection hidden by filtering or paging. Select an entry to filter **Access overview**, then search or step through the matches. Use the `×` beside the entry name to clear the filter. Select a line and column to open the registration. After selecting an entry, follow the **Shortest call path** to inspect each step in the source. For equally short routes or repeated calls, use **Choose call site** to pick a line and column. Select **Change** to try another route. Only resolved direct calls connect the steps. Asynchronous submissions and unresolved indirect calls stay outside the synchronous path.

   **By handler** appears when there are more than six origins, several resolved handlers and at least one shared handler. Choose a handler, then narrow the list by thread, IRQ or keyword. Definition locations distinguish handlers with identical names. Switching back to a group with the same search terms restores its page.
7. In **Threads and entries**, select **Related only** and search by thread, function or file. Registrations that share a handler appear together. Select a thread name to see its registration or a function name to expand its access list. Select a line and column to locate that access in the diagram and source. These entries follow static direct calls. Pause at a breakpoint to check which thread actually ran.

For other text files such as JSON, **Current file** shows symbols from the language service.

You can also open the selected function from **Current file → Call paths → Control flow**. Click a statement and choose **Enter callee** in its details to follow a call across files. Line and column numbers distinguish multiple calls within one expression. Alt-Left returns to the original statement. A `#if` decision represents alternatives selected at compile time.

![The processing loop, its decision and early exit, with the selected condition in the native editor](media/studio-function-flow.png)

The matching compilation database supplies application and dependency translation units for the active target. The index follows project headers through each translation unit’s include directories. Focusing a header with no execution symbols lists its includers in the details. Without a matching database, the index reads C/C++ files under the application directory and follows resolvable relative includes. Other project sources opened explicitly can join the current index. The graph reports parsed, reused and skipped files.

Trusted local workspaces store analysis of saved files under `.cache/zephyr-view/` in the project root. Reopening the project checks file contents before reusing the index. Unsaved edits are analyzed in window memory. Removing this directory causes the index to be rebuilt on the next open.

![Application call graph beside its source in the native editor](media/studio-native-project.png)

![Two printf call sites with distinct arguments and source lines](media/studio-native-calls.png)


## Trace an object to an interrupt and a task

Right-click an object name in the native C/C++ editor and choose **Zephyr View: Track Object at Cursor**. You can also open **Programming Studio → Object trace** and search by name. The definition path distinguishes file-static objects that share a name.

In the example below, IRQ 18 enters `adc_isr`, where `sample_count++` reads and writes the counter. The `consumer` task runs `worker`, which calls `read_samples` to read the same counter. Select an accessing function on the map to open its first access in the source editor. The list groups reads, writes and read/write operations by function. Expand a group and select any occurrence in source order, including separate tokens on the same line. The current line has a background highlight and other occurrences stay underlined. Choose **Function flow** to inspect that function. **Project panorama** and **Concurrency** follow the selected object into those views. For a semaphore, follow the same steps to locate its `k_sem_give` and `k_sem_take` calls. When several paths connect one entry point to an access, the canvas shows one shortest path of direct calls. Explore alternative callers in the call graph and check runtime ordering in the debugger.

To trace a structure member, select its instance, such as `model.page`. The list identifies resolved pointer aliases. When the target is uncertain, pause the Zephyr GDB debugger to inspect the object address, target address and any symbol available in the stopped frame. Resuming clears those addresses.

When tracing the mutex `fs_lock`, follow **Wrapper call chains** from `yaffsfs_Lock` or `yaffsfs_Unlock` to individual calls in the application. Choose **Add wrapper relationship**, then select a function and the operation it performs. Manual relationships are saved per workspace and application and can be removed individually.

![IRQ 18 and the consumer task access the same counter, with the increment open in the native editor](media/studio-object-trace.png)

Choose **Rename…** beside the object name, enter a new name and select **Preview rename**. Review the definition, declarations and use sites, then choose **Apply rename**. Save the edited documents in VS Code or undo the multi-file edit in one step. Source changes require a new preview. If the index is incomplete, the new name conflicts or macro expansion leaves a binding unresolved, the form explains why the edit cannot proceed.

## Edit source and declare types beside the design

Open `src/main.c` under **Generated source**. Click a declaration or instruction with an underlined line number to center its object or step on the diagram. You can also focus the preview, use the up and down arrow keys to choose a mapped line, and press Enter. Double-click a line or select **Edit source** to edit beside the diagram. In an exported application, **Save** or Ctrl+S (⌘S on macOS) writes the actual project file. If the file was edited elsewhere and its line numbers can no longer be verified, the editor opens at the top and displays a notice. For a new design, choose **Save to design**, then save the design document. Export writes the saved text for that file. A hand-edited `src/main.c` retains overwrite protection.

After switching between files, select **Edit source** to resume at your last selection. Double-click a preview line to jump to that line. If you only opened a draft to read it, opening it again after a diagram change shows the regenerated code. If both your draft and the diagram have changed, you can choose which version to keep when saving.

![Edit a generated C hook in place, save, and open its native editor](media/designer-source.gif)

Select **Open project file…** next to the generated-file selector to search the project’s sources, headers and configuration files, or select **Browse…** to use the system file picker. For example, if your application is in `apps/blinky` and its driver lives in `drivers/display` in the same workspace folder, enter the filename or a few letters from its path to open it beside the diagram. Search covers the full list. Select **Show more** to browse further matches. **Project source → Choose file…** and **Project symbols → Choose file** support the same search for C/C++ files. Use **Open project file…** for `Kconfig`, `CMakeLists.txt` or devicetree overlays. Select **Back to preview** to see the generated code again.

To find a declaration, open **Project symbols → Choose file**. After selecting the file, filter by types, functions, global variables or file-static variables. Select a declaration to see its source. The studio uses the active language service when available. The local source index may omit declarations generated by complex macros.

To add a structure, choose its header and select **New source type → struct**. Enter the type name, field names and field types, verify the target path and create it. Use `enum` for an enumeration or `typedef` for an alias. Review the inserted declaration in the file buffer and save it. The library on the left also has a **New source type…** shortcut. Use **Design enums → Add enum** for the values used by modeled operations.

![Select a source file, create a C++ structure, locate its declaration and save](media/studio-source-types.gif)

Generated C/C++ source uses the active VS Code theme for keywords, strings and comments. Double-click a line to edit it with syntax colors. Choose **Open original** to use semantic highlighting, completion and refactoring from your language extension. The native editor and the studio share edits to project files.

## Trace a function to its call site

In the project studio under **Current file → Call paths**, select a root function. Expand **Callees →** to follow calls made by the function or **← Callers** to trace the functions that call it. Select a function name for its definition or **Call L…** to see the arguments at the call site. A recursive path ends at the repeated function. Selecting a source line or moving the editing caret can also locate its call or enclosing function in the diagram.

Choose **Current file** for locally recognized direct calls or **Project** for the C/C++ language service's cross-file hierarchy. Expand `pipeline_run` from `main`. Click a function for its definition or expand its call sites to inspect the arguments. **Back to source** restores the root reader. If indexing is still in progress, use **Refresh hierarchy**. Incoming and outgoing coverage varies by provider.

![Expand C and C++ project calls, find a caller and return to the source](media/studio-project-calls.gif)

For example, open `tests/fixtures/uml-firmware/src/cpp_pipeline.cpp` from the repository. Select `calibrated_pipeline::process`, then the call site for `c_sensor_read`. The source shows `c_sensor_read(raw)`. Select **Go to definition** to query the C/C++ language service in VS Code. A single result opens in the studio. Multiple candidates appear in a list with their files and lines. Choose **Back to call site** to return to the line that passes `raw`. If no result appears, check whether the language service has indexed the project with its build configuration.

If a sampling thread reads channel 3 through `DRIVER_READ(3)`, select its entry function under **Current file → Callees →**. The tree lists `DRIVER_READ(3)` in source order with the label “Unexpanded · check target”. Click **Source L…** next to it to inspect the invocation. Open the driver header and check the expansion against the active build’s macro definitions to identify the implementation. An all-caps spelling alone can also receive this label.

![Selecting the sampling thread’s unexpanded invocation reveals line 12 in the source pane](media/studio-macro-site.png)

In the processing thread, `int (*transform)(int) = driver_transform;` stores a function address. The next line, `transform(sample)`, passes the sample and makes the call. Select the processing thread under **Current file → Callees →**, then click the indirect call’s line number to see its argument. When a function pointer is passed as a parameter, the same call site can reach different functions on successive executions. To identify the implementation that handled a sample, break in a candidate function and check its argument and caller frame. You can use the same technique for dynamically dispatched member calls.

## Inspect a thread’s call stack at a breakpoint

While the target is running or waiting during a step, select **Stop Debugging** to interrupt and end the session. You can also operate the built-in debugger from a terminal. [Standalone GDB debugger](gdb-debugger.en.md)

1. In the native source editor, click the gutter beside an executable line to set a breakpoint. In a trusted workspace, use **Start debugging** in the toolbar. A single project debug configuration starts immediately. If the project has several, select one from **Debug configuration** in the same toolbar first. Without a launch configuration, supported targets use the ELF, GDB and board settings from the current build.
2. Once stopped at a breakpoint, open **Call stack** in the toolbar. If several sessions are active, pick the **Debug session** first. Use **Stopped thread** to switch between paused threads when more than one is available. Frame `#0` is where the selected thread stopped, followed by its callers. These frames come from the debug adapter for this stop through the Debug Adapter Protocol (DAP).

   Switch back to the previous thread with **Stopped thread** to restore loaded stack pages, the filter and scroll position. This requires all threads to remain paused, at most 256 loaded frames per thread and valid, distinct frame IDs. Resuming execution, writing a variable or invalidating the stack triggers a fresh read. Variable inspection reads values from the current frame.
3. Filter loaded frames by function, file, depth or line, for example `read_fifo #12 L31`. A `+` beside the count indicates more frames are available. Select a function name for its source or **Inspect** for its variables. Choose **Back to stack** or press `Esc` to restore the filter and position. **More frames** requests up to 32 frames. To reach a deeper call, enter `#155` and choose **Load toward #155** to request up to 128 more frames. Click again if the adapter returns only part of the stack. Optimization and debug symbols affect the frames and source locations available. Choose **Step into**, **Step over** or **Step out**, then compare the new stop.

   To compare several frames for the same function, filter the list and use **↑** and **↓** or the arrow keys to cycle through matches. Press `Enter` or select a function name to open its source while keeping the list open. In the filter, press `Shift+Enter` to inspect the selected frame even without source.

   After returning to the list, use `↑` and `↓` to stay in the Inspect column. For a multiword search, click ↶ **Remove last filter term** to broaden the search one word at a time. The selected frame stays selected if it still matches.

   When several but not all loaded frames match, choose **Inspect** and then **Filtered**. Use the arrows to move between matching frames. Click **Filtered** again to restore all frames or **Matches** to see frames with the same name and source.

   The variable list remembers your place in the original list and the eight most recent filters for this inspection. Remove a term or choose **Clear filters** to resume reading. With at least 12 visible changes or frame differences, drag the slider to preview the position and variable name. Release to go to that row or press `Esc` to cancel.

   Choose **Clear** or press `Esc` in the search field to show all loaded frames with the selected frame in view.

   After reviewing the full stack, choose **↶ Restore filter** to recover your query, context, selected frame and scroll position. Switching threads or reaching another stop clears this saved view.

   With more than 32 loaded frames, drag the slider or use the arrow keys to select a frame. After filtering, the slider appears for more than 32 matches and moves only among them, even when context is visible. Check the function and location as you move. Press `Enter` to open the source or `Shift+Enter` to inspect the frame.

   Choose **Context** to see the loaded frames around a match. The arrow keys still move between matches. Choose **Matches** to restore your filtered list and position. With no filter, click the frame number to locate the frame under inspection or the top of the stack.
4. Open **Inspect state**, select a frame under **Inspect frame**, enter an expression and choose **Add watch**. After stepping or changing frames, locals appear first. A watch showing `…` is still being evaluated. Adding a watch evaluates only the new expression. Choosing **Remove** leaves the other watches unchanged.

   When a search matches at least two values, click ↑ or ↓ or use the up and down arrow keys in the search field to cycle through them. Choose **Variables** or **Watches** to stay within that group. Return to the previous group, filter or stack frame to resume at the last highlighted value. With **Changes only** enabled, the arrows still navigate changed values. After **Clear filters**, choose **↶ Restore filters** in the same spot to recover the query, group, changes setting and current match.

   With at least 24 ordinary search matches, drag **Seek matching value** to preview the position and variable name or watch expression. Release to jump there or press `Esc` to cancel. While you drag in **Variables**, watch results update the counts without interrupting the drag, even when the final batch arrives. A change to the matches in your current group cancels the preview to avoid landing on a different item. In **Watches** and **All**, the drag also continues as the final batch arrives if the matching items and their order stay the same. The same applies when you drag **Seek change**. If the set or order of changed entries changes, the drag stops.

   After browsing other variables, click **◎** between the search arrows or press `Enter` in the search box to reveal the current match. If you have yet to select a match, this takes you to the first one. If that value changed, **Changes only** or **Differences only** keeps it selected. Move to another change and clear the checkbox to find it in all matches.

   **Reading watches 1/2** means one of two evaluations has returned. Its value or error appears immediately in the list and on the pin, while pending rows show `…`. Changes and history update when all evaluations finish. Writing a variable during the read marks affected results as **Value invalidated**.

   **Add watch** reveals the new result. Entering the same expression again locates the existing row, ignoring leading and trailing spaces. A row hidden by the current filter appears temporarily as **Outside filter**. Choose **Back to input** or press `Esc` to restore the original filter and scroll position.

   When paused, select **Edit** beside a writable variable. Compare the new value with the original and choose **Set**. If the write fails, correct the value in place and retry. An unchanged value causes no write. Choose **Cancel** or press `Esc` to discard the edit. Switching threads, frames or scopes discards the pending value.

   **Read back** shows the value returned by the debugger alongside the previous value. If the new value no longer matches the filter, its row temporarily shows **Outside filter**. Choose **Back to results** or press `Esc` to restore the filtered view. If readback is unavailable, check the variable again in the inspector.

   While **Reading watches** is visible, you can switch frames or reveal the source. Only results for the inspected frame appear. Wait for the refresh to finish before editing variables.

   During one pause, **Previous frame**, **Next frame** and the frame list can reuse recently read locals for the same thread. Watches are evaluated again for the selected frame. Writing a variable, switching threads or resuming execution invalidates the saved values.

   In narrow panes, long variable names and pointer values can appear on separate lines. When you choose **Edit** or jump to a change, Studio scrolls the name and value below the filter bar together if space permits. The input or current value takes priority in a short pane.

   While paused, select **Memory** beside a variable to preview up to 16 bytes in place. Select it again or press `Esc` in that row to close the preview. Your manually entered address stays intact. The button appears only when the debug adapter supports memory reads and provides a memory reference for that variable.

   Use **−16** and **+16** to inspect adjacent 16-byte pages. Choose **Base** to return to the variable address. The open preview keeps up to eight pages and labels reused data **Cached**. Select **Refresh** to clear those pages and read the current location again.

   During the same pause, select **Refresh** at the same address and offset to highlight bytes that changed since the previous read. Select the changed byte count to see each offset and its old and new values.

   Choose **Offset** and enter a byte offset from the variable’s base address, such as `+0x103` or `-1`. Select **Go** or press `Enter`. Press `Esc` to cancel. An outline marks the target byte and underlines show changes after a refresh.

   After paging or seeking, use **Back** and **Forward** to revisit a byte or a whole page. Hover to preview the destination. Each memory preview keeps the last 32 positions. Refreshing adds no entry. Moving to a new position after going back replaces the forward history.

   Select a hex byte to see its relative offset, `uint8`, `int8` and printable ASCII character. A space appears as `␠`. Use Left or Right to move one byte, Up or Down to move one row, and Home or End to select the first or last readable byte on the page. Moving within a page reuses its data. Select **Refresh** to read it again.

   After refreshing, choose **Next** or press `F3` to cycle through changed bytes on this page. Hold Shift while clicking or press `Shift+F3` to go backwards. For a single change, choose **Locate**. Expand the change count and select a pair of old and new values to jump directly to that byte.

   Use `−16` or `+16` to revisit a memory page and restore its last selected byte. To compare the same byte position across pages, select a byte and press `Page Up` or `Page Down`. If the read ends before that position, the inspector shows **Unavailable**. Choose **Base** to return to the first page and clear its selection.

   Use **Previous frame** and **Next frame** to move through loaded frames in numerical order. Click the file and line to see the inspected frame in the editor with the inspector open. Choose **Reveal pause location** on the toolbar to see the source for frame `#0`.

   When several loaded frames in one thread share a function name and source, select **Matches 1/3** to skip other functions with the arrows or list. Frame numbers keep their original stack depth. Select it again to restore all frames at the current selection. Switching threads or resuming clears the filter. A match alone does not prove recursion and may include overloads when signatures are unavailable.

   Switch directly between matching frames at the same stop to compare top-level local variables. **vs #0** identifies frame `#0` as the reference. Choose **Differences only** and use the up and down arrows to locate differing values. Duplicate names, incompatible types and unreadable variables are skipped. The previous frame is not retained for comparison if it exceeds 4096 rows.

   Expand and filter variables in one frame, then switch to another. Choose **↩ #0** to return to frame 0 with its variable path, filters, grouping and scroll position restored. Select the return button again to switch back. Only the previous frame in the same thread at the same stop is retained. Resuming execution or writing a variable clears the cached view. Watch expressions are evaluated again on every return.

   While viewing variables, choose **Call stack** in the debug toolbar to see the current frame among its neighbors. For example, choose **Back to inspection #20** or press `Esc` to resume browsing the variables and filters of frame 20. Choose **Back to stack** to restore the original filtered results.
5. In frame `#0`, choose **Step over** or **Step into**. When both stops have the same identifiable thread, top function and caller chain, the inspector highlights changes to comparable locals and watches as “previous value → current value”. Choose **Changes only** to hide unchanged values. Use `↑` and `↓` to move between filtered changes in variables and watches. Select the counter to locate the current change. Select a previous and current value pair as a starting point, or press `Home` or `End` to reach the first or last change. Continuing execution, switching threads or frames, or an incomplete stack prevents comparison with the previous step.
6. Choose **All**, **Variables** or **Watches** and optionally turn on **Changes only**. Combine names, types, previous values and current values with spaces, as in `count int 42`. Each row must match every term. Each scope remembers its scroll position. Stepping keeps the query. Press `Esc` in the filter box or choose **Clear filters** to clear the query, turn off **Changes only** and return to **All**. When the debugger provides a unique expression, choose **Watch** beside the variable to add it. **Reveal watch** moves to the corresponding expression, temporarily showing a hidden watch with the **Outside filter** label. Choose **Back to variable** or press `Esc` on that row to restore the original variable and scroll position.

   Select an underlined watch expression to reveal a loaded variable. A link appears only when the expression uniquely identifies a variable you can watch. Choose **Back to watch** or press `Esc` to restore the group, filter and scroll position. Neither action evaluates the expression or reads variables again.

   After viewing an array element during a stop, you can follow an underlined watch such as `ring[71]` back to its cached page. Choose **Back to watch** to restore the page you came from. The link expires when the page leaves the cache or execution resumes.

   Separate filter terms with spaces. To replace the last term, click **↶** beside the result count. Focus returns to the search box with your group and **Changes only** or **Differences only** selection intact.

   In the change summary, click the **Previous step** line or **vs** frame number to open the previous step or comparison frame in the editor. Your inspected frame and filters stay in place. Links appear only for verified source locations.
7. Select `▸` to expand a structure or array. For example, follow `Locals › packet › samples › [24]` to inspect a member. Each new level starts with clear filters. Select `samples` in the path above to return to the array, or `Locals` to jump straight to the local variables. Within the same pause and stack frame, going back restores that level’s filters and scroll position. Focus returns to the item you expanded. Press `Enter` to open it again.
   With the built-in Zephyr GDB adapter, fixed arrays with a known length above 100 are shown in groups of 100. Drag the slider to preview an index range and release it to load that group. The filter searches the current group and watches. To keep a specific element in view, add an expression such as `ring[1800]` or `grid[2][7]` to Watches.
   To go straight to an element, click the range beside the slider, enter a zero-based index and select **Go** or press `Enter`. For example, enter `2047` to reveal and highlight `ring[2047]`. The button stays disabled for out-of-range values. Press `Esc` to cancel.
   To watch a member or a field reached through a pointer, expand the value and choose **Watch**. Examples include `packet.bank[1].code` and `ptr->bank[1].samples[127]`. C++ access groups such as `public` stay out of the expression. Quick watch and editing are unavailable for ambiguous local names.
8. To keep inspecting `[24]` after a step, choose **Follow path** in frame `#0`. When the thread, top function and caller chain stay the same, the inspector checks the local path up to four levels deep. It checks names, types and any expressions and addresses the debugger supplies. The root variable needs an expression. If GDB supplies only a member name or array index, it must be unique within a verified parent. The inspector then reads fresh members, restores filters and highlights changes. Change paths or choose **Stop following** to turn it off. If the step context changes, the debugger writes a value or the path cannot be verified, the inspector stops following and explains why.
9. Choose **Pin** on a watch row to keep an expression visible above the list, even when you switch to **Variables** or filter out that watch. After a step you can compare values such as `packet.fields[1].value = 20 → 21`. Use the mouse wheel over the pins to scroll sideways. Select an expression to see its full watch row. Even after switching between pins, click the highlighted pin again, choose **Back to pin**, or press `Esc` on the watch row to return to where you started. Choosing **×** unpins the expression and keeps it in the watch list. Switching debug sessions clears the pins.
10. Pin a watch and step through frame `#0`. From the second comparable stop, choose **History** on the pin. **All** shows up to 12 stops, newest first. For example, if the readings are `20 → 21 → 21 → 22`, both readings of `21` appear. Choose **Changes only** to see just the adjacent pairs `21 → 22` and `20 → 21`. Resuming execution, changing context or writing a value through the debugger starts a new history. An unreadable watch breaks its own history. When you return from the history at the same stop, refreshing the readings keeps focus on the same **History** button.
11. Select either value in a pair to see its source while execution stays paused at the current line. Click **Now L…** in the history header to return to that line while keeping the comparison and scroll position. After checking a caller in **Call stack**, choose **Back to watch history** or press `Esc` to return to the same watch row and stop comparison. With a stop focused, use `←` and `→` to switch between the earlier and later values, `↑` and `↓` to move within the same column, `Home` and `End` to reach the first or last row, and `Enter` to reveal the source. Choose **Back to inspector** or press `Esc` to restore your place.
12. With at least two watches pinned, open **History** and choose **Compare watches** to see all pins at the same two consecutive stops. The latest pair opens by default. To inspect a particular step in **Changes only**, choose **Compare →** between the old and new values. Select either value to view its source. Choose **Back to changes** or press `Esc` to return to the original change. The current watch comes first, followed by other watches that changed. If you pinned a watch later or a read failed, missing values appear as **Not recorded**. Select **‹** or **›**, or press `←` or `→`, for an older or newer pair. Select a line number at the top to reveal the source. Stepping again brings up the latest pair.

    With at least three consecutive stops, **Changes** shows how many watches changed between each pair of stops, oldest first. An underline means the current watch changed too. A dashed border marks incomplete records. If no change is known, a dash means data is missing and `0` means all values were recorded. Hover for line numbers and variable names. Click a count to inspect that pair, or use `Home` and `End` for the first and last pairs.

    To follow only the selected watch, choose **«** or **»** beside the counts, or press `Shift+←` or `Shift+→`. Hover to preview the target stops. Each jump goes to an underlined change, skipping missing readings and changes to other watches alone. Browsing history leaves execution paused at the current instruction.

    **Unchanged this step** counts other watches only when both stops have complete, identical values. Four or more collapse automatically. Click the count to expand or collapse them. Your choice lasts until you close history. The selected watch, changed values and incomplete readings stay visible.

    To switch watches, open another watch’s history and choose **Compare from this watch**. You can also hold `Shift` and click another watch with complete readings in the comparison list. Both stops and the collapsed state stay in place. Change markers and navigation follow the new watch. For a quick look, choose **Back to comparison** to keep the original watch.
13. Select a row marked **›** in **Compare watches** to open that expression’s history with both stops highlighted. Use **Switch watch** to inspect another pinned expression at the same two stops. Only watches recorded at both stops are available. Switch to **Changes only** or select a stop to view its source without moving execution. Choose **Back to comparison** or press `Esc` to return to the same pair of stops and row, then **Back to inspector** to leave the comparison. Rows marked **Not recorded** on either side cannot be opened.

![The studio shows the stopped thread, numbered stack frames and their source locations](media/studio-call-stack.png)

In this QEMU run, frame `#0` stopped in `c_sensor_read` at `c_sensor.c:14`. Select frame `#1` to return to `cpp_pipeline.cpp:24` and see where `calibrated_pipeline::process` passed `raw`. The remaining callers are `pipeline_run` and `main`.

## Define a flag type and check a high bit

Choose **New design → Enums and bit flags**. The type library defines `Status.ready = 1` and `Status.alarm = 2147483648`. Replay the included firmware capture. Bitwise OR produces `2147483649`, masking with `alarm` produces `2147483648`, and shifting right by 31 yields `1`.

Create an enum in the type library, add its members, and choose the type and member under **Operand type** in the instruction properties. The members hold unsigned 32-bit values for use in calculations and conditions. References follow a rename. Reassign instructions that use a member before deleting it.

## Edit source with the diagram beside it

Open an application’s `.c` or `.h` file and choose **Live C source diagram** from the Command Palette. In the source editor, change `k_sem_take(&ready, K_FOREVER)` to `k_sem_give(&ready)`. The signal arrow changes direction as you type. Switch views to inspect calls, thread entries or type declarations in the current file. Expand a struct, union or enum to see its members and follow source locations back to the definition. While a delimiter is incomplete, the preview retains the previous valid diagram and explains why. Use the firmware sequence to check which operations actually ran.

For a visual design, choose **Edit JSON beside** to open its `.zephyr-program.json` text. Both editors share the document and undo history. While a JSON edit is incomplete, the last valid diagram stays visible with canvas editing suspended. Completing the edit restores the canvas.

![Follow the pointer in VS Code to edit a signal operation and expand a source type](media/program-views.gif)

## Exercise: move an operation to another branch

1. **Save as** a copy of the firmware example. Open **Control flow** and select the `double` step in `scale`. Expand **Move selected step…** on the right. Pick the same function, the other branch of the condition and an insertion position, then select **Move step**. Select the `samples` queue in the architecture and choose one of its **Accesses** to go to the sender or receiver.
2. Delete the send step in `sensor` from your copy and expand **Concurrency checks**. Select the wait risk to locate the receive on the empty queue. To restore its peer, choose **Connect nodes**, select `sensor` and then `samples`, check that the proposed API is `k_msgq_put`, and choose **Confirm connection**. Check the findings again.
3. For an operation in a shared function, **Accesses** lists the entry points and threads that can reach it through calls. These checks cover the graph. Drivers, interrupts and hand-written C may supply additional peers. With only senders, the queue can buffer messages up to its capacity before the next send has to wait. You can still export a design with these findings.

![Connect nodes, move a step and inspect accesses in the installed extension, with pointer and bilingual captions at 1920×1080](media/program-authoring.gif)

## Edit the design and build the program

1. Reopen the original firmware example and save a fresh copy. Change the initial value of `sensor` to `5`. Inspect the threshold of `40` in `scale` and the `+1` operation on the other branch. When rebuilt, this case should produce `6`.
2. Add a thread, function or kernel object in the library. Choose **Connect nodes**, select the source and destination, then inspect the direction, operation and kernel API on the right and choose **Confirm connection**. Connecting a thread to a queue sends a message. Reversing the endpoints adds a receive. In a thread, function or main entry you can add calculations, calls, delays, conditions or bounded loops and change their order. For hardware access, add a driver hook and implement the corresponding `uint32_t zv_hook_<name>(uint32_t value)` in `src/user_hooks.c`. It can call your Zephyr driver and return a reading.
3. **Save** writes the design document. **Save as** makes a separately editable copy. **Export application** creates a new application under a parent folder of your choice. It contains `CMakeLists.txt`, `prj.conf`, `src/main.c`, `src/user_hooks.c` and `design.zephyr-program.json`. Open that design later and select **Update project source** to compare the current `src/main.c` with the proposed C in a VS Code diff. **Apply reviewed changes** saves the design and updates the source. If the C file has local edits, export a copy and compare the changes. Review a fresh diff if the design or source changes during review.
4. Open the exported application, choose a board and select a build method in the workbench. Add the CMake definition `ZV_TRACE=ON` to record events. From the application directory in a configured Zephyr environment, run either example below. For local sources and modules, see the [offline CMake guide](cmake-integration.en.md).

```sh
cmake -S . -B build -G Ninja -DBOARD=mps2/an386 -DZV_TRACE=ON
cmake --build build
```

```sh
west build -b mps2/an386 -d build . -- -DZV_TRACE=ON
```

## Watch your own code execute

Capture the QEMU console in a file. In PowerShell, use `cmake --build build --target run 2>&1 | Tee-Object -FilePath run.log`. In Bash, use `cmake --build build --target run 2>&1 | tee run.log`. On hardware, capture the firmware console with a serial terminal. Select **Follow log** to see appended events or **Import log** to inspect a finished capture. Playback speed controls the viewing interval. A static import accepts up to 4 MiB.

The bundled v2 capture contains 18 events. When `relay` calls `scale`, `call-enter` shows the input of 42 and `call-return` shows the result of 84. Older v1 captures record only the return and still play back. To inspect an exported application, open its `design.zephyr-program.json`, choose a file under **Generated source**, then select **Open source**. When `src/main.c` matches the preview, VS Code selects the step’s source line. If it differs, the editor opens the actual file and prompts you to review the changes.

Each highlight uses the step, thread context and value printed by firmware. The graph fingerprint matches program structure. Verify the running firmware version separately when changing build options or drivers. Rebuild and capture again after editing the graph. For live stack frames, arguments and locals at a breakpoint, see the [thread debugging exercise](threads.en.md).

[简体中文](visual-program.md) | **English**
