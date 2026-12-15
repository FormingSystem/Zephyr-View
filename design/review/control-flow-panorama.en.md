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

### Tracing synchronous entry points

Opening **Callers** lists direct callers by default. Choosing **Trace to entry** starts a reverse search from the current target along synchronous calls. Each entry function appears once, with its bindings such as `main`, a thread, an IRQ or a work item, and the minimum number of calls to the target. In long lists of callers, callees or entries, filter by function name, file path or line and column.

Selecting an entry name follows a shortest synchronous path by default. Suppose `main` calls `commit_config` through either `sync_now` or `retry_save`. In turn, `commit_config` calls the target `save_config` at two sites. All four paths take three calls. Select `main` and choose one of the two callees. Studio fills in the link to `commit_config`, then asks which call site to use by line and column.

### Comparing paths from the same entry

Adding a direct call to `save_config` in `main` changes the entry distance from 3 to 1. Selecting `main` now follows that direct path. To explore the longer paths, choose **Compare paths** on the same row.

1. Each fork lists only calls that can still reach the target. Each call site gets a row with its line and column and any known branch condition. Studio sorts the rows by the minimum number of calls remaining, breaking ties by source position. The call to `save_config` is marked “Direct”. Both `sync_now` and `retry_save` show “Min. 3 calls”.
2. Choose `sync_now` and Studio keeps the only intermediate call, `commit_config`, on the path. At the next fork, choose the first call or the retry. Studio expands the shared part of the paths on demand, avoiding a list of every combination.
3. At the first fork, choose **Change entry** to pick a different starting point. At later forks, choose **Previous choice** to go back. Choose **Direct callers** to return to the original list or press `Esc` to cancel. If only one path is available for comparison, Studio previews it and waits for you to choose **Use path**.

Applying a path closes the list, keeps `save_config` as the current target and leaves the flowchart and editor in place. Choose **Up one level** to open the immediate caller at the selected line and column.

Tracing and comparison use the current index and build information from functions already analyzed. They do not verify every build condition in the project. Studio excludes calls known to be compiled out and flags paths with uncertain conditions. Comparison skips functions already on the current path to avoid cycles. A notice indicates when the search reaches a limit and results may be incomplete. A function with no known callers still needs an entry binding to appear in the list. Asynchronous wakeups do not count as synchronous calls.

When the index refreshes for the same application, Studio checks each file, function and call site starting at the target. It restores the path only if every step has a unique exact match. If any step is missing or ambiguous, Studio infers a path again from the current target and leaves any choice of call sites to the reader.

### Following asynchronous work submissions

Suppose `K_WORK_DEFINE(save_work, save_work_fn)` registers a handler and `key_isr` submits the work with `k_work_submit(&save_work)`. If the queue dispatches it, the handler follows `save_work_fn → commit_config → save_config`. The submission does not make `key_isr` a synchronous entry point for that path. The static index identifies bindings and submission sites. It cannot confirm whether a particular submission ran or which worker thread handled it.

- From the handler path, find the submitter. When the path starts at a known work handler, open **Callers** and choose **Async sources**. Each work item lists its registration and every submission or scheduling site. Select a submission to open the enclosing function at that call. Choose **Return to handler path** to restore the original path and target.
- From a submission, find the handler. In the submitting function’s **Next level** list, choose **Open handler** for the submission. The handler starts a separate path. Choose **Return to submission** to revisit that call in the original function.

| Work item | Static registration | Dynamic initialization | Submission or scheduling |
| --- | --- | --- | --- |
| Regular | `K_WORK_DEFINE` | `k_work_init` | `k_work_submit`, `k_work_submit_to_queue` |
| Delayable | `K_WORK_DELAYABLE_DEFINE` | `k_work_init_delayable` | `k_work_schedule`, `k_work_reschedule`, `k_work_schedule_for_queue`, `k_work_reschedule_for_queue` |
| User | `K_WORK_USER_DEFINE` | `k_work_user_init` | `k_work_user_submit_to_queue` |

For initialization and submission, Studio tracks only named work items declared at file scope and passed directly by address. Queue-specific APIs take the work item as the second argument, such as `retry_work` in `k_work_schedule_for_queue(&queue, &retry_work, delay)`. Other APIs use the first argument. Cancellation does not count as a submission.

The work item, registration site and handler must each resolve uniquely within the current build. Repeated initialization, shadowed names, pointer aliases and member expressions do not establish a link. The list excludes sites known to be compiled out and flags unique matches with uncertain build conditions. The registration remains visible even when Studio cannot confirm a submission site.

### Navigation checks

1. Have `commit_config` call `save_config` at `config.c:81` and retry at `config.c:83`. In **Next level**, verify that both calls share a row. Select line 83, enter the callee from the retry statement and choose **Up one level**. Check that the selection returns to line 83. Put both calls on the same line and select each by column.
2. Open `save_config` directly at its definition with several callers available. Switch callers in **Callers** and check that the flowchart still shows `save_config`. Choose **Go to caller** and check that the selected caller opens.
3. In a narrow editor pane, follow several calls. Check that long paths collapse and that the lists switch and close. Select an earlier function and check the selected call statement. Verify that **Relationships** and **Call graph** both remain accessible.
4. Check an indirect call, an ambiguous overload and a library function with only archive information. Each site should remain inspectable without jumping to a guessed implementation. Verify that the list excludes thread and interrupt registrations from synchronous calls to their handlers.
5. Trace `save_config` in the `main` example above. Confirm a distance of 3 before adding the direct call and 1 afterward. Select the entry name to check the default path. Trace to the entry again, choose **Compare paths** and select `sync_now`. At the second fork, go back and change the previous choice. Press `Esc` to cancel and check the original path, flowchart and editor position. Compare again and follow `commit_config` to the retry on line 83.
6. Refresh the index without changing the source and choose **Up one level**. The selection should still be on line 83. Trace again, move that call and refresh. Verify that Studio does not apply the old selection to a different call site.
7. Submit `save_work` from both `key_isr` and another function. In **Async sources** on the handler path, verify one registration and two submissions. Visit each submission and return. Then open the handler from the submitter and check that returning selects the exact submission. Verify that submitting work did not add `key_isr` to the synchronous entries.
8. Register `retry_work` with `k_work_init_delayable`, schedule it on a specific queue and verify that the link follows the second argument. Add another initialization site and verify that Studio no longer links the work item to a guessed handler.
9. Keep one path to the target and add a recursive call to an earlier function on the path. Check that comparison avoids revisiting the same function and that the preview replaces the original path only after you choose **Use path**.

## Future proposals for review

- **Remember multiple paths.** Consider preserving the target, selected call site and expansion state for each entry point so readers can switch between paths.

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
