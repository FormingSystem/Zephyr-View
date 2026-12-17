# Look up code in the manual

[简体中文](manual-lookup.md) | **English**

Choose **Search Zephyr manual** in the sidebar. If you don’t have a search term yet, start with a source under **Browse by topic**.

| Question | Where to start |
| --- | --- |
| Which version of the documentation am I reading? | [Check the source tree](#check-the-source-tree) |
| Will this call wait while another thread owns the lock? | [Compare two mutex calls](#compare-two-mutex-calls) |
| Does passing `K_NO_WAIT` make a call safe in an interrupt? | [Check interrupt restrictions](#check-interrupt-restrictions) |
| Did the option in my configuration file take effect? | [Check the serial setting](#check-the-serial-setting) |

## Check the source tree

Check that the path in the manual points to the Zephyr source tree your application uses. If the root `VERSION` file is readable and has the required fields, the version appears beside the path. A vendor’s tree can differ from upstream even when the version numbers match.

- **Guides** covers Zephyr View tasks such as [checking your west workspace](west-workspace.en.md).
- **Zephyr docs** lists chapters from the local `doc/` tree. To learn when to use a lock, select **Kernel and threads** and search that topic for `mutex`.
- **API reference** lists APIs from the local `include/zephyr/` tree. To check parameters or return values, select a declaration and choose **Open file** to read the header.

If the manual reports no local Zephyr checkout, you can still read the bundled guides. Follow [Build your first image](../GETTING_STARTED.en.md#build-your-first-image) to check the selected project and Zephyr path before looking up local documentation.

## Compare two mutex calls

1. Select `k_mutex_lock` in a C file, right-click and choose **Search Zephyr Manual**. Open the declaration under **API** and find the timeout parameter and return values.
2. Choose **Find examples** and select a code block containing the call. Choose **Show context** to read the surrounding text. If you see **No indexed examples**, open the [queue and mutex test results](threads.en.md#check-queues-and-locks-on-hc32f4a0).
3. In the Zephyr View repository, open `tests/fixtures/concurrency-probe/src/main.c`. Compare the two calls to `k_mutex_lock(&shared_lock, K_NO_WAIT)` in `check_lock`. Between attempts, the function signals the owner to release the mutex and waits for confirmation.

Another thread owns the lock on the first attempt, so expect an immediate `-EBUSY`. After release, the successful retry returns `0`. The test output `mutex busy=1 reacquired=1` confirms both checks passed. If you see `-EAGAIN`, check which call timed out. The final timed wait in this example is on a semaphore.

## Check interrupt restrictions

`K_NO_WAIT` means the call returns without waiting. To see which APIs you can call from an interrupt service routine (ISR), compare the mutex and semaphore calls in the [`check_lock` example](#compare-two-mutex-calls).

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

[简体中文](manual-lookup.md) | **English**
