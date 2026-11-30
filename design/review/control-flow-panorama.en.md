# Function control flow in the application panorama

[简体中文](control-flow-panorama.md) | **English**

The application panorama expands the selected function alongside project functions, tasks and objects. Its entry also represents its project definition. **Locate project function** selects this row. Read the body down the page. Branch bodies indent one level, and loop backs and jumps run along the side. Each call site remains individually selectable. Cross-file calls and concurrency relationships connect the corresponding statement to its implementation or object. The relationship overview remains independently accessible.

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

## Reading a function body vertically

Version 0.5.62 centered nodes by graph level. Unequal branch lengths could push consecutive statements in the same branch into different columns. Function flow, the expanded function in the application panorama, and the UML activity canvas now use one row per step in parser-defined reading order. Each nesting level indents by 20 pixels. Both branch bodies share an indent and the common successor aligns with the decision. Unbraced and single-line source follow the same rule.

Review two easily misread paths. Mutually exclusive arms on adjacent rows each connect to their own successor. A loop update appears below its body and links back to the original update expression in the source. Long transfers use side tracks with independent lanes for overlapping vertical intervals. A long function opens at the focused node. The toolbar can fit the entire diagram.

## Visual grammar and navigation

| Source construct | Reading the diagram |
| --- | --- |
| if / else if / else | Show the keyword and expression and label the outcomes Yes and No. Both continuing arms lead to one shared successor. |
| switch | Label dispatch edges with case values or default. Preserve fallthrough and direct break to the successor outside the construct. |
| while / for / do…while | Show the test, body and return path. A for loop continues through its update. A do loop enters the body first. Empty loops remain visible. Only an actual exit from a constant-true loop reaches subsequent statements. |
| goto / labels / continue / return | Show the transfer and direction. A goto reaches its named label in the same function. A continue reaches its enclosing loop continuation. A return reaches the function exit. Mark statements disconnected from the entry as unreachable with text and subdued styling. |
| Preprocessor conditions and macros | Identify build-time alternatives and preserve source spelling. When reliable parsing is unavailable, show the reason and keep source and application relationships accessible. |

Read the main path downwards, with branch labels near their respective outlets and return edges in the side gutter. Hover reveals source locations. Selection exposes neighbors and navigation. Reuse pan, zoom, context menus and history. Application relationships retain cross-file calls, objects and concurrency. Both function-flow entry points use the same static graph.

## Implementation and verification order

1. Verify the control-flow model by checking endpoints, reachability, joins and forbidden paths for alternatives, loops and jumps.
2. Connect application focus to control-flow requests tied to the current function and index revision. Preserve the overview and reuse function navigation.
3. Distinguish decisions, transfers and unreachable code through text and line styles. Preserve individual call sites within a branch.
4. Regress the reported source and examples with switch, goto and loop exits. Check the default view, precise source location and return to the overview from the actual entry point. Report automated and UI results separately.

[简体中文](control-flow-panorama.md) | **English**
