# Function control flow in the application panorama

[简体中文](control-flow-panorama.md) | **English**

The application panorama shows the call tree on the left and the current function’s control flow on the right. In a narrow pane, the tree sits above the flowchart. Drag the divider or focus it and use the arrow keys to resize the panes. Double-click to restore the default proportions. Hide the tree to use the entire canvas for the flowchart.

Opening a project focuses on the application function at the source cursor or the application entry. Selecting a call site in the current function highlights its statement in the flowchart. Selecting that statement highlights the corresponding call site in the tree. Click a function node to open its implementation, or select a call site with a unique definition and choose **Enter callee**.

## Proposed static call paths (for review)

This section describes a future interaction. Version 0.5.76 still uses the call tree above. Static analysis shows routes that may reach a function. Reserve “Current call stack” for actual frames from a paused debugger.

Start at `save_config`. Which threads can save configuration, and where does a retry originate? The example has four execution entries, three direct callers and four call sites. The sync thread and work queue both pass through `commit_config` and share its two sites. Counting them again for each entry would inflate the total.

### Three reading areas

| Area | What stays visible | Interaction |
| --- | --- | --- |
| Left · Current path | One vertical path from the selected entry to the target. Each level identifies the call to the next level. Below it, show only the current function's direct calls in source order. | Choose a level to show its function and highlight the call to the next level. A disclosure opens children in place. A line number locates a call. A function name enters the implementation. |
| Right · Function flow | Control flow within the current function and the selected statement. | Select a call statement to locate its site on the left. Keep the line and column in source view. Retain the existing previous step, next step and branch choices. |
| Below · Call origins | The tracked target, grouped by entry or direct caller, with file, line and column where needed. | Select a route to change context or a location to inspect its statement. Keep the original target and origins while moving up. Track the current function to change targets, or return to the original target. |

Use about one third of the width for the left pane. Stack the path above the flow in narrow panes and allow readers to collapse downstream calls. Keep the adjustable divider and independent viewports. The overview still supports cross-module discovery. Use symbols and locations in the origins list for shared suffixes to avoid drawing long lines across panes.

### Selection, expansion and navigation

- Give the current level the editor selection color, a filled dot and a Current label. Use a soft green background and down chevron for expanded rows. Use a neutral background, right chevron and hidden direct call count for collapsed rows. Leaves have dots. When a selected row is open, keep its down chevron and prioritize the selection color. Shapes and text remain distinguishable in high contrast.
- Up one level returns to the calling statement along the selected path. Go to entry jumps to its start. History restores the target, current level, route, call site and disclosure state. Disable upward navigation at the entry. When starting at a definition with no known route, offer the available origins first. Never assume the first row is the actual caller.
- Identify paths by definition and call site IDs at every level. Distinguish file-local functions with identical names, overloads and multiple calls on the same line. Preserve expansion per call site. When recursion revisits a function on the path, link back to its level and stop automatic expansion.

### Multiple entries and concurrency boundaries

Query the full index for the selected scope independently of canvas expansion. Show whether the scope covers the application or the complete build. Distinguish thread instances, startup functions, interrupts and work handlers. Allow multiple routes from one entry to expand incrementally. Count direct callers by definition and sites by location. For large result sets, show groups and counts first, load another level on demand and preserve both the current route and an indication of remaining results.

In the example, `key_isr` calls `k_work_submit` to submit `save_work`. After dispatch, `save_work_fn` calls `commit_config` on a worker thread. Expand the work queue row to reveal the trigger. Use a dashed handoff labeled Submit. Upward navigation stops at `save_work_fn` because the interrupt handler is outside that synchronous chain. Label callback registration and wakeups separately as well.

Distinguish unresolved indirect calls, missing implementations and truncated searches. Dim paths excluded by the build and omit them from active entry counts. List candidates with unknown conditions separately. If no caller was found, show the search scope. Mark only confirmed entry points as entries.

### Review walkthrough

1. Choose `config.c:83` on the sync thread route. The flow should select the retry. Choose `config.c:81` to select the initial call. Return to the target and move up one level to verify that the exact chosen statement is restored.
2. Select the same site on the work queue route, navigate up to `save_work_fn` and reveal its asynchronous trigger. Switch back to the sync thread and confirm both routes remain distinct.
3. Expand `config_lock` and keep `write_config` closed. Check the disclosure, current level, leaves and source locations. Try Up one level, history Back and Previous step separately.

## First-screen acceptance for hello_world

```mermaid
flowchart TD
    main([main]) --> init["int value = 0;"]
    init --> hello["printf(Hello World…) · L12"]
    hello --> assign["value = 10;"]
    assign --> value["printf(value…) · L14"]
    value --> test{"if (value) · L15"}
    test -->|Yes| yes["printf(value is true…) · L16"]
    test -->|No| no["printf(value is false…) · L18"]
    yes --> loop{"while (1); · L20"}
    no --> loop
    loop -->|Loop| loop
    dead["return 0; · L21 · Unreachable"]
    style dead stroke-dasharray: 5 4
```

Each of the four calls has its own source location and navigation. The decision names the source condition. Following either arm leads to its common successor. Line numbers refer to the reported example. The static diagram preserves source-level branches. Recognizing a literal constant loop suffices for this example without propagating preceding assignments.

## Visual grammar and navigation

| Source construct | Reading the diagram |
| --- | --- |
| if / else if / else | Show the keyword and expression and label the outcomes Yes and No. Both continuing arms lead to one shared successor. |
| switch | Label dispatch edges with case values or default. Preserve fallthrough and direct break to the successor outside the construct. |
| while / for / do…while | Show the test, body and return path. A for loop continues through its update. A do loop enters the body first. Empty loops remain visible. Only an actual exit from a constant-true loop reaches subsequent statements. |
| goto / labels / continue / return | Show the transfer and direction. A goto reaches its named label in the same function. A continue reaches its enclosing loop continuation. A return reaches the function exit. Mark statements disconnected from the entry as unreachable with text and subdued styling. |
| Preprocessor conditions and macros | Identify build-time alternatives and preserve source spelling. When reliable parsing is unavailable, show the reason and keep source and application relationships accessible. |

Read the main path downwards, with branch labels near their respective outlets and return edges in the side gutter. Hover reveals source locations. Selection exposes neighbors and navigation. Each diagram has independent pan and zoom controls. Both share context menus and navigation history. Application relationships retain cross-file calls, objects and concurrency. Both function-flow entry points use the same static graph.

## Implementation and verification order

1. Verify the control-flow model by checking endpoints, reachability, joins and forbidden paths for alternatives, loops and jumps.
2. Connect application focus to control-flow requests tied to the current function and index revision. Preserve the overview and reuse function navigation.
3. Distinguish decisions, transfers and unreachable code through text and line styles. Preserve individual call sites within a branch.
4. Regress the reported source and examples with switch, goto and loop exits. Check the default view, precise source location and return to the overview from the actual entry point. Report automated and UI results separately.

[简体中文](control-flow-panorama.md) | **English**
