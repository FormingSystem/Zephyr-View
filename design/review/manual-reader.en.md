# Manual search and reading experience review

[简体中文](manual-reader.md) | **English**

2026-12-18 · Baseline of Zephyr View 0.5.168 (`c8efe77`) with a local Zephyr 4.5.0 tree. See the [0.5.169 verification results](#verification-results) below.

**Keep a single reading area.** Browse tasks on the left, read articles and API entries in the center, and navigate long articles on the right. Results appear while searching. A topic, a whole comparison row or a search result opens in place. Opening a project file requires an explicit source action.

[Open the interactive sample](manual-reader.html?lang=en) · [Read the mutex API](manual-reader.html?lang=en&page=k_mutex_lock) · [Wide guide](manual-reader.en.png) · [Narrow return-code lookup](manual-return.en.png)

Open the sample offline in a browser. It searches only two guides and five API examples. The source panel demonstrates location information. The language and appearance buttons are for review only. The extension follows VS Code. The findings and targets below describe the baseline.

![Memory allocation guide with the topic tree and page outline](manual-reader.en.png)

## Three walkthroughs

1. **Choose a solution without knowing an API name.** Compare the allocators under Memory management. Click anywhere on “Reuse equal-size frames” and read the constraints on `k_mem_slab_alloc`. Go back to the comparison table. Each diagram uses 192 bytes to illustrate layout. The separate four-frame example calculates an application’s capacity requirement.
2. **Diagnose an API result.** Press `/`, enter `k_mutex_lock -EBUSY` and press Enter. Reverse the terms and try again. Check whether you can distinguish an immediate failure from an expired wait and see why the call is forbidden in an ISR.
3. **Look elsewhere without losing your place.** In the memory guide, limit the search to this page, enter `k_sem_take` and choose “Search the entire manual”. Open the API and return. Finally, open `k_thread_stack_space_get`. The Chinese sample demonstrates how to check the declaration, return codes and source when a translation is missing.

## Query audit

With the extension dependencies installed, run `node design/review/manual-baseline.cjs <zephyr-source-root>` at the repository root. Supply a directory containing `doc` and `include/zephyr`. The [read-only script](manual-baseline.cjs) runs the existing index in each language. Both runs indexed 3,112 files from the same project without falling back to a partial index. Ranks start at 1. Counts refer to records returned by the specified filter.

| Intent | Observed in the release | Proposed rule |
|---|---|---|
| Lock timeouts | `互斥锁超时` returned 0 records and `互斥锁 超时` returned 7. For `串口中断`, inserting a space raised the count from 0 to 88 | Recognize technical phrases and synonyms while preserving identifiers. Both forms should retrieve the same key results |
| Read the main topic | Among 106 results for `互斥锁`, the kernel mutex chapter ranked 37th and `k_mutex_lock` 48th. For `互斥量` their ranks were 2 and 11 | Lead with the guide and public APIs for topic names. Group subsequent mentions by article with expandable passages |
| Choose an allocator | `如何分配内存` returned 0 results. For `内存分配` the heap chapter ranked 11th of 15 with no `k_heap_alloc` match. For “memory allocation” the chapter ranked 95th of 120 in English | Provide a decision guide linking heaps, fixed blocks and relevant APIs |
| Diagnose a return code | Under the error filter, `-EBUSY k_mutex_lock` returned one match and the reverse order returned none. `k_mutex_lock()` worked but adding `返回值` returned none | Recognize symbols, codes, configuration names and fields independently. Intersect them, rank exact identifiers first and open the matching field |
| Check dependencies | Both editions had two `CONFIG_NVMEM` tags. The dependency filter found none in Chinese and two in English | Index structured facts independently of translated prose. Allow different full-text rankings while keeping technical facts consistent |
| Browse by topic | 45 of 111 API subtopics opened on a missing translation in Chinese. Synchronization led to `z_spinlock_key` in `spinlock.h`. Mutexes and semaphores appeared in a general group under `kernel.h` | Open a guide with actual content and offer related public APIs. File counts describe files. Keep disclosure controls separate and make each count share its column’s destination |

Search the entire manual by default. Narrow the scope explicitly to the topic or page. When no results match, explain the scope and offer to widen it without losing the query. Arrow keys select, Enter opens the entry and Esc dismisses the overlay. Retain advanced filters, history and bookmarks. Make the active scope clear after switching topics.

## Content audit

**Validate API constraints before expanding summary coverage.** The unit counted here is a declaration. A name can occur more than once. Index counts and individual page checks measure different things. Summary coverage alone cannot establish completeness.

- **Error reasons.** Of 40,697 declarations, 21,929 had Chinese summaries and 18,768 lacked one. Of 2,879 negative return-code records, 2,876 had an English reason and none had a Chinese reason field. Both editions tagged 181 `-EBUSY` declarations, but only 136 matched the Chinese filter. Preserve structured codes and conditions, flag untranslated reasons and avoid guessing from a generic error name.
- **Parameters and interrupts.** In the same English `kernel.h`, the `k_mutex_lock` parser recognized five parameter and return fields with LF and zero with CRLF. Normalize newlines while retaining source lines. Of 89 ISR-capable entries, 14 had a timeout parameter. Only 12 mentioned `K_NO_WAIT` in English and none in Chinese. Check each contract individually.
- **Three cases to verify.** `k_mutex_lock` is forbidden in an ISR. `k_sem_take` requires `K_NO_WAIT` in an ISR and can return `-EAGAIN` on a reset during a wait. `k_mem_slab_alloc` treats waits as `K_NO_WAIT` with `CONFIG_MULTITHREADING=n`. Put these distinctions before the examples.
- **Empty sections and illustrations.** The 847 Chinese documents had 6,511 sections. Across 407 documents, 498 sections contained only a title, including 374 first headings. The current reader already skips some. All six sections in `doc/build/cmake-ref/index.rst` were title-only. Show valid child pages or a missing-content notice. English whole-article previews contained 219 image references in 68 documents, Chinese previews zero. The thread states text still refers to the missing `thread_states.svg`. Restore local assets and localized captions. Keep natural dimensions, shrink to fit, support enlargement and identify missing figures.
- **Version and origin.** In a controlled heap document with the same path and title, the bundled Chinese edition displaced a vendor note. Match version, source fingerprint, locale and source anchors. Code comments must not determine the article language. Only show prose in the active language. Preserve identifiers, paths and values. Keep declarations and facts accessible while identifying untranslated parts. Open just the file when a reliable line is unavailable.

Review the [edition selector](../../extension/manualEditions.js), [index](../../extension/manualIndex.js), [reader](../../extension/media/manualSearch.js), [source navigation](../../extension/manualSearch.js) and [Chinese content generator](../../tools/build_manual_zh.py). The metrics script measures the index. Recheck individual pages and window behavior separately.

## Layout and interaction

At a 13 px font, widening the current window from 819 to 820 px shrank the text area from 783 to 466 px. The Chinese table grew from 259 to 354 px high. At 820 × 510, resizing away and back reset the virtual memory address layout scroll position from 450 to 0. At 360 × 640 the toolbar took 142 px, rising to 172 px at a 16 px font. The topic list had 79 buttons in the tab order.

| Available width | Sample layout | Production requirement |
|---|---|---|
| Above 75 em | Topics on the left, article in the center, outline and related links on the right | Prioritize about 42 em of readable article width and highlight the current section |
| Above 59 through 75 em | Keep topics and open the outline on demand | Protect table width and keep navigation near the reader |
| Up to 59 em | A single article with two on-demand panels | Return focus to the trigger on close. Stack diagrams, group table fields and scroll code locally on very narrow screens |

Adapt to the actual font and available space. Restore the heading and paragraph offset on reflow. Back also restores the query, scope and selection. Use arrow navigation in the tree and provide a way to skip it. Follow editor theme, contrast and focus cues. Convey state independently of color.

## Implementation and acceptance after review

1. **Content and index.** Fix newlines and field loss first. Match the sets of declarations for error and dependency filters across languages. Review the API examples, missing editions and vendor changes. Add regression fixtures for figures, empty sections and long articles.
2. **Search and direct navigation.** Rank an exact API first with or without parentheses. Reordering terms should open the same return field. Both Chinese mutex synonyms should place the main chapter in the first three results. Retain full text, categories, history, bookmarks and explicit source navigation.
3. **Reader and performance.** Verify in VS Code with both languages, light and dark themes, and 13 and 16 px fonts. At 360 px target a resting toolbar at most 60 px high with no page overflow. Keep the current paragraph visible across breakpoints. Isolate caches by project, source version and language. Update incrementally in the background and discard stale responses. On the same warm project, target a 95th percentile below 150 ms from input to visible results over 30 queries. Check that other views stay interactive while indexing.

## Verification results

The offline sample covered 7 pages × 2 languages × 14 widths for 196 layouts. The following checks used the 0.5.169 package and the same local source tree.

- **Search and reading.** Both Chinese terms for a mutex ranked the kernel chapter first and `k_mutex_lock` second. Searching in Chinese for mutex timeout with or without a space returned 18 results. Both orders of `k_mutex_lock -EBUSY` showed the complete declaration and the matching return value. Clicking the space beside an API in the allocation table opened its entry. Back returned to the table.
- **Coverage.** Chinese summaries were available for 21,930 of 40,697 declarations. Of 3,075 negative error records, 2,181 had a Chinese explanation. The remaining 894 retained the code with a missing explanation notice. Among 847 Chinese articles, 65 regained 200 local image references. Text inside SDK artwork is unchanged. Parent headings now link to child sections. Length limits still affect two previews.
- **Environment and layout.** The package upgraded 0.5.168 in an isolated VS Code 1.151.0 profile on Windows. Checks covered Chinese in a light theme and English in a dark theme at widths of 1,393 and 359 pixels. With the 13 px base font and a simulated 16 px font in the test page, the narrow toolbar measured 42 and 51 pixels respectively. A new editor accepted input while indexing was still running.
- **Latency.** Each language warmed up with ten API names, then repeated them three times. Timing ran from the input event to the second animation frame callback after the first result updated, including the input delay and extension messaging. Both sets of 30 queries measured 110 ms at the 95th percentile. This estimates warm search latency on the test machine and excludes initial indexing.

[简体中文](manual-reader.md) | **English**
