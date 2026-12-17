# Manual review · Reading beyond a search hit

[简体中文](manual-lookup.md) | **English**

Three tasks still interrupt reading in the [previous three-pane design](manual-reader.en.md). Pasting a call can miss the API, an introductory paragraph can look like the end of an article, and an error code can scroll its function name out of sight. Keep one reader and handle all three tasks in place.

## Observations and decisions

The baseline uses Zephyr View 0.5.169 (`c78fc22`) with a local Zephyr 4.5.0 checkout. Each language indexed 3,112 files. The table includes both counts and individual reading checks.

| Action | Observation | Decision |
| --- | --- | --- |
| Paste `k_mutex_lock(&m, K_NO_WAIT);` | No results in either language. The name alone finds nine examples | Recognize only a single known call. Keep the original input and filters. Preserve literal searches for multiple statements and unknown symbols |
| Omit a letter in `k_mutex_lok` | The reader only suggests shortening the query | When All or API has no results, offer up to three nearby names from the current index. Search only after selection. Back restores the original text |
| Search for a mutex | The first Chinese hit shows 65 characters from an eight-section article. Of 763 Chinese documents with multiple sections, 579 open with fewer than 200 characters, including navigation pages | Offer neighboring headings after the result in source order. Skip redundant links when children are already listed. Avoid loading the entire article into every hit |
| Compare APIs | Long declarations precede the Chinese snippet, with tags such as `@warning` mixed into the text | Lead with a readable explanation relevant to the query. Keep parameter names and error codes. Retain full declarations, warnings and source access in the details |
| Inspect `-EBUSY` at 359 pixels | Scrolling to a return value loses the API name. Switching results on a wide screen can reset the reader to the declaration | Keep the name, position and a route back to results inside the narrow preview. Use consistent positioning for paging and Enter. Restore saved positions first when going back |
| Read the glossary | Closing bold delimiters can remain visible next to Chinese characters. A scan found 782 candidate pairs in prose nodes across 232 articles | Resolve emphasis at delimiter boundaries. Preserve code, escapes and source positions. Avoid stripping asterisks globally |

## Installed reader review

Searching for `mutex` in English exposed a raw `.. doxygengroup::` directive in a tracing article. Of 524 occurrences in the local English index, 442 matched one indexed header, 23 matched several and 59 had no match. Counts include only indexed declarations inside balanced group markers in the current headers.

Show the group identifier for standalone directives without options. Link to a group only when the match is unique. Keep ambiguous and unknown identifiers readable. Check duplicate names, header updates, code samples, source offsets and the return path.

## Two acceptance paths

1. **Look up usage.** Search for a mutex, follow the introduction to the locking instructions and go back. Check the query, selected result and reading position. Try `k_mutex_lock return values`, paste a complete call and verify the actual declaration and examples.
2. **Diagnose an error.** Type `k_mutex_lok` and confirm that spelling stays unchanged. Select a suggestion and go back. Check that `k_mutex_lock -EBUSY` and its reverse locate the same field. Step between results 20 and 21 with long descriptions. In a narrow window, return to the list to compare hits without opening a source file.

Repeat in both languages, light and dark themes and split windows. Check Chinese emphasis, pointer syntax, links and match offsets. Keep test data and installation profiles in an isolated cache under the project.

[简体中文](manual-lookup.md) | **English**
