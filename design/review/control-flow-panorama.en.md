# Function control flow in the application panorama

[简体中文](control-flow-panorama.md) | **English**

The application panorama shows the call tree on the left and the current function’s control flow on the right. In a narrow pane, the tree sits above the flowchart. Drag the divider or focus it and use the arrow keys to resize the panes. Double-click to restore the default proportions. Hide the tree to use the entire canvas for the flowchart.

Opening a project focuses on the application function at the source cursor or the application entry. Selecting a call site in the current function highlights its statement in the flowchart. Selecting that statement highlights the corresponding call site in the tree. Click a function node to open its implementation, or select a call site with a unique definition and choose **Enter callee**.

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
