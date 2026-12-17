# Look up code in the manual

[简体中文](manual-lookup.md) | **English**

Two calls to `k_mutex_lock` pass exactly the same arguments. Why does only the second call acquire the lock? If the function name appears as a link, select it to look up the local declaration. Choose **← Back** to return here, then pick the task that fits what you know.

| What you have | Where to start |
| --- | --- |
| A project that may use a different SDK | [Check the source tree](#check-the-source-tree) |
| A task but no function name | [Find a locking API by task](#find-a-locking-api-by-task) |
| A return value or a log entry | [Compare two mutex calls](#compare-two-mutex-calls) |
| Code you want to move into an interrupt handler | [Check interrupt restrictions](#check-interrupt-restrictions) |
| An option in `prj.conf` | [Check the serial setting](#check-the-serial-setting) |
| A search term with no matches | [Troubleshoot empty results](#troubleshoot-empty-results) |

## Check the source tree

Choose **Search Zephyr manual** in the sidebar. Check that the path at the top of the manual points to the Zephyr source tree your application uses. If the root `VERSION` file is readable and has the required fields, the version appears beside the path. A vendor’s tree can differ from upstream even when the version numbers match.

- **Guides** covers Zephyr View tasks such as [checking your west workspace](west-workspace.en.md).
- **Zephyr docs** lists chapters from the local `doc/` tree. To see how threads share a resource, start with [the mutex example](#find-a-locking-api-by-task).
- **API reference** lists documented APIs from the local `include/zephyr/` tree. To check timeout arguments, return values and calling restrictions, select a declaration and choose **Open file** to read the header.

On the Guides home page, click a name under **Browse by topic** to start reading. The arrow expands subtopics. Click a document count to open an article, or a header count to inspect APIs. A topic with only headers opens the APIs directly. Use the article menu or the arrows next to it to read another article in the same topic. **Back** restores your place in the directory.

The manual follows the VS Code display language. In English, it uses your project’s English documentation. In Chinese, it prefers project translations and offers offline translations matched by path and heading. The version beside a translation identifies its reference edition and may differ from your project. If a translation or an API summary is unavailable, choose **Open file** to check the local source.

If only the bundled guides appear, check whether the workspace is trusted. Follow [Build your first image](../GETTING_STARTED.en.md#build-your-first-image) to check the selected project and Zephyr path.

## Find a locking API by task

Two threads share a buffer. If one thread is writing to it, the other needs to skip this attempt immediately. Start in the topic browser and look for a way to synchronize the threads.

1. Choose **Zephyr docs → Kernel and threads → Synchronization**. In a narrow window, use the drop-down menus.
2. Locate the document whose path ends in `mutexes.rst`. Click the entry count beside the file and open the section on locking a mutex. In the examples, the second argument to `k_mutex_lock` controls how long the thread can wait. Note the function name and choose **Back to topics**.
3. Switch to **API reference** and check that **Kernel and threads** is still selected. If **Synchronization** is selected, choose **All**. A header can cover several topics. For example, `kernel.h` declares both mutex and semaphore APIs.
4. Click the API count beside `kernel.h`. Enter `k_mutex` in the expanded list. Select `k_mutex_lock` and locate `timeout` and `K_NO_WAIT`. Which error code does the function return immediately when another thread owns the mutex?
5. Choose **Back to topics**. The list keeps the `k_mutex` filter and your selection. Select `k_mutex_unlock` to check who can release the mutex.

In a wide window, choose a topic on the left, read in the center and use **In this article** on the right to move between sections. Choose **Hide outline** for long declarations. In a narrow window, choose **…** beside search to reveal the navigation controls.

You can also search **All** for “mutex” and open *Mutexes*. After the introduction, choose a heading under **More in this article** to keep reading. Choose **← Back** to return to your search results.

## Compare two mutex calls

Select `k_mutex_lock` in a C file, right-click and choose **Search Zephyr Manual**. If the manual is open, you can also choose **All** and paste `k_mutex_lock(&shared_lock, K_NO_WAIT);`. When you paste a single call to an indexed API, the manual looks up the name and keeps the full call in the search box.

Under **API**, check `timeout` and the return values. In a narrow window, the API name and result number stay visible as you scroll. Choose **‹ Results** to collapse the entry and compare other APIs. To see a call in context, expand the entry, choose **Find examples**, select a code block and choose **Show context**.

If you see **No indexed examples**, open the [queue and mutex test results](threads.en.md#check-queues-and-locks-on-hc32f4a0). The source is in `tests/fixtures/concurrency-probe/src/main.c` in the Zephyr View repository. There, `check_lock` calls `k_mutex_lock(&shared_lock, K_NO_WAIT)` twice.

| When the call runs | Expected result | Check in the log |
| --- | --- | --- |
| Another thread has signaled that it owns the lock and still holds it | `-EBUSY` immediately | `busy=1` |
| The caller has asked the owner to release the lock and received confirmation | `0` on acquiring the lock | `reacquired=1` |

The output `mutex busy=1 reacquired=1` confirms that both checks passed. The last field, `semaphore timeout=1`, records a timeout in `k_sem_take`, which returned `-EAGAIN`. When reading the log, identify the call that produced each return value.

## Check interrupt restrictions

`K_NO_WAIT` means the call returns without waiting. To see which APIs you can call from an interrupt service routine (ISR), choose **Search all** and look up each function from the [mutex example](#compare-two-mutex-calls).

| API | What to look up | What this means for the example |
| --- | --- | --- |
| `k_mutex_lock` | Search for the name, select **API** and choose **Open file**. The comment above the declaration prohibits locking a mutex in an ISR. | Neither call can run in an ISR, even with `K_NO_WAIT`. |
| `k_sem_take` | Search for the name, select **ISR tag** and click the line number beside `@isr_ok`. The comment requires `K_NO_WAIT` in an ISR. | The last call passes `K_MSEC(10)`, so it cannot run in an ISR as written. |

If there is no matching tag, choose **API** and check the header for your version. A missing tag alone cannot tell you whether the call is allowed.

## Check the serial setting

Right-click the `CONFIG_SERIAL=y` line in `prj.conf` and choose **Search Zephyr Manual**, or choose **All** and search for `CONFIG_SERIAL` alone. Under **Current build**, check the application and board, then select the line number to open the generated `zephyr/.config`. For sysbuild, this shows the main image’s value.

| Result | What it tells you |
| --- | --- |
| **Enabled** or **Disabled** | The last generated value was `y` or `n`. If you just edited the configuration, configure again before checking. |
| **Not listed in this build** | The file has no entry for this option. Its absence alone cannot confirm that it is disabled. |
| **No matching build configuration** | Check the application and board, then choose **Configure** on the Build page and search again. |

Which serial port does the console use? Follow the [configuration and devicetree exercise](../GETTING_STARTED.en.md#change-an-option-and-check-the-firmware) to find the generated `zephyr/zephyr.dts`. Check which node `zephyr,console` points to. The value `CONFIG_SERIAL=y` alone cannot identify that node.

## Troubleshoot empty results

Check which search box you are using. The same term can give different results in the list of APIs and in the text.

| Symptom | Next step |
| --- | --- |
| You may have mistyped an API name | In **All** or **API**, enter `k_mutex_lock` and try removing the `c` in `lock`. If there are no matches, select a suggested name to search again. Choose **← Back** to restore your original input. |
| `kernel.h` is missing under **Synchronization** | Choose **All** under **API reference → Kernel and threads**. Enter `kernel.h` at the top. |
| `-EBUSY` has no matches in the expanded list for `kernel.h` | The list filters by name or number. Open `k_mutex_lock`, choose **Article** beside search and enter `-EBUSY`. |
| You want usage examples from other files | Choose **All** beside search, enter `k_mutex_lock` and select **Examples**. If the current article has no matches, you can also choose **Search the entire manual**. |
| The manual still shows old content after switching source trees | [Check the source tree](#check-the-source-tree) and choose **Reindex**. If a file is still missing, [check index coverage](../GETTING_STARTED.en.md#check-index-coverage). |

[简体中文](manual-lookup.md) | **English**
