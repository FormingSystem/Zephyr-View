# Function control flow in the application panorama

[简体中文](control-flow-panorama.md) | **English**

In **Project panorama → Control flow and relationships**, the current function’s flowchart fills the canvas. By default, a single clickable call path sits above it. Studio starts at the application function under the source cursor or the application entry. Long paths automatically collapse the middle levels. Choose **Hide call relationships** to hide the path and **Show call relationships** to restore it.

## Following a call path

| Question | Action | Expected result |
| --- | --- | --- |
| Where did this path enter the current function? | Choose **Up one level** or select an earlier function on the path. | The flowchart selects the statement that calls the next function on the path. **Previous step** retraces the selected branch within a function. |
| Who calls it directly? | Open **Callers**. Select a caller’s name or **Go to caller** on its row. | The name changes the path and keeps the target in view. **Go to caller** opens the caller. When there are multiple possible origins and no established path, the reader chooses one. |
| What does it call? | Open **Next level** and select a source location or function name. | A line and column locate the call site. The name opens the implementation when Studio can identify a unique one. Calls to the same implementation share one row, with a separate location for each call. |
| How do I follow a statement into another function? | Select a call with a unique implementation in the flowchart and choose **Enter callee**. | Studio appends the callee to the path and shows its implementation in the flowchart. |

**Callers** and **Next level** share the same list area. Opening one closes the other. Select the same button again to close the list. **Relationships** shows connections across modules. **Call graph** lets you compare individual call sites. A static path shows possible calls in the code. To see which functions led to a particular stop, open the debugger’s **Call stack**.

### Navigation checks

1. Have `commit_config` call `save_config` at `config.c:81` and retry at `config.c:83`. In **Next level**, verify that both calls share a row. Select line 83, enter the callee from the retry statement and choose **Up one level**. Check that the selection returns to line 83. Put both calls on the same line and select each by column.
2. Open `save_config` directly at its definition with several callers available. Switch callers in **Callers** and check that the flowchart still shows `save_config`. Choose **Go to caller** and check that the selected caller opens.
3. In a narrow editor pane, follow several calls. Check that long paths collapse and that the lists switch and close. Select an earlier function and check the selected call statement. Verify that **Relationships** and **Call graph** both remain accessible.
4. Check an indirect call, an ambiguous overload and a library function with only archive information. Each site should remain inspectable without jumping to a guessed implementation. Verify that the list excludes thread and interrupt registrations from synchronous calls to their handlers.

## Future proposals for review

The following ideas go beyond the current direct-call navigation.

- **Group origins by entry point.** Consider four execution entries, three direct callers and four call sites for `save_config`. The sync thread and work queue both pass through `commit_config`. Each group should keep its route, with the shared initial call and retry each counted once in the total. Exclude paths removed by the build from active entry counts and list candidates with unknown conditions separately.
- **Distinguish asynchronous triggers.** The interrupt handler `key_isr` calls `k_work_submit` to submit `save_work`. After dispatch, `save_work_fn` calls `commit_config` on a worker thread. Synchronous navigation should stop at `save_work_fn`. List submissions, registrations and wakeups separately to avoid placing the interrupt handler on the worker’s stack.
- **Remember multiple paths.** Consider preserving the target, selected call site and expansion state for each entry point. Recursion could link back to a previous level. Report unresolved indirect calls, missing implementations and truncated searches separately. A function with no known caller might still have callers outside the search scope.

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

Read the main path downwards, with branch labels near their respective outlets and return edges in the side gutter. Hover reveals source locations. Selection exposes neighbors and navigation. Application relationships retain cross-file calls, objects and concurrency. Both function-flow entry points use the same static graph.

## Implementation and verification order

1. Verify the control-flow model by checking endpoints, reachability, joins and forbidden paths for alternatives, loops and jumps.
2. Connect application focus to control-flow requests tied to the current function and index revision. Preserve the overview and reuse function navigation.
3. Distinguish decisions, transfers and unreachable code through text and line styles. Preserve individual call sites within a branch.
4. Regress the reported source and examples with switch, goto and loop exits. Check the default view, precise source location and return to the overview from the actual entry point. Report automated and UI results separately.

[简体中文](control-flow-panorama.md) | **English**
