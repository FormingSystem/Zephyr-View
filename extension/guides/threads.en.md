# Follow a value between two threads

[简体中文](threads.md) | **English**

Open **Zephyr View → Programming Studio → Concurrency → Open full concurrency report → Program draft**. Start with **Message queue** to see who receives a sample produced by another thread. Try the design offline, then build the generated application with west or CMake.

![Sampling and processing threads using the same message queue](media/studio-native-concurrency.png)

![Follow the pointer in VS Code to choose a component, find the receive call and inspect its local variables at a breakpoint](media/thread-studio.gif)

## Choose what crosses the thread boundary

| What you need | Component | What to observe |
| --- | --- | --- |
| Send a value for another thread to consume | Message queue | The producer sends a `uint32_t`; the consumer receives a copy. The example prints `received 42`. |
| Wait until another thread is ready | Semaphore | The count starts at zero. One give allows one take. The example prints `permit acquired`. |
| Let two threads update the same counter | Mutex | Both workers protect the increment with the same lock. Look for 1 and 2 in the output. Scheduling determines lock acquisition order. |

Select a thread on the diagram to change its stack size and priority. Select the queue to edit its capacity. Change 4 to 8 and find the third argument of `K_MSGQ_DEFINE` under **Generated project files → src/main.c**. Switch to **Create at run time** and find both `k_thread_create()` calls in `main()`. The stack and thread control block have static storage duration. Their storage exists before the thread is submitted to the scheduler. The example enables eight preemptible priority levels in `prj.conf`.

## Build and check the source

1. Select **Export sample project** and choose a parent folder in the system dialog. The extension creates a new child such as `zephyr-threads-msgq`. Select **Open in New Window**. If a project with the same name exists, choose another parent.
2. In **Build**, choose the exported application, a board and a build method. If your SDK includes QEMU, try `mps2/an386`. Configure and build. For an emulated target, run `cmake --build . --target run` in the build directory. In a west workspace, you can also run `west build -d <build-directory> -t run`.
3. In **Programming Studio → Concurrency**, choose `samples`. Select `k_msgq_put` under **Send** and `k_msgq_get` under **Read or wait**. Check the receiver’s `&value` and timeout argument. Select `samples` in the center to open its declaration. For a semaphore the sides show give and take operations. For a mutex they show release and acquire operations.
4. Entry buttons open `K_THREAD_DEFINE`, `k_thread_create` or `main`. A `hello_world` application with only `main` and no concurrency object shows an empty state. Check conditional or indirect calls against the target configuration and a running image. To examine blocking operations in interrupts or indefinite waits in work handlers, choose **Open full concurrency report → Source analysis → Analyze application**. Select the diagnostic’s file and line to review the saved source.

## Check queues and locks on HC32F4A0

Open `tests/fixtures/concurrency-probe` in the Zephyr View repository. Under **Build**, select this application, the Zephyr tree that provides the UYUP board, and `uyup_rpi_a/hc32f4a0pitb`. Use a separate build directory. After configuration, open **Programming Studio → Concurrency** and choose `samples`. On the left, `produce` writes the queue from the `producer_a` and `producer_b` registrations. On the right, `check_queue` reads it and is reachable from `main`. Select `shared_lock` to open the lock or unlock sites in `hold_lock` and `check_lock`. Each producer sends samples numbered 0 through 31 through a two-slot queue.

The onboard debug probe on UYUP-RPI-A-2.5 connects to PA9 and PA10. These FG2 pins route functions 32 and 33 to **USART4 TX and RX**. Check that `zephyr,console` points to `serial@4001d800` in the generated `zephyr.dts` and that the driver enables the USART4 clock. Board revision `ce7103498f56` selects USART1. Use the SWD breakpoint below to read results with that revision. With the corrected board configuration, open the serial port whose USB serial number matches the onboard probe (COM6 in this run), select 115200 baud, 8N1 and no flow control, then start the firmware.

The following lines were captured on the physical board while the concurrency program ran from RAM with the corrected configuration. The first checks the number and checksum of the 64 samples and their order within each producer’s stream. The second checks that an immediate lock attempt fails while another thread owns the mutex, succeeds after release, and that a timed wait expires on the empty semaphore.

```text
queue received=64 checksum=10592 sequence_errors=0
mutex busy=1 reacquired=1 semaphore timeout=1
ZV concurrency PASS
```

To inspect the same results in the debugger, set a breakpoint on the output in `main` and expand `probe_result`. Its fields correspond to the serial output once `finished` is 1.

## Check the received value in the debugger

Set a breakpoint on the consumer's successful `printk` after the receive. Start a VS Code debug configuration for this firmware, for example with Cortex-Debug. When the target stops, open **Paused stack → Read threads**. Choose the execution context, frame and local scope. Look for `consumer_entry` and `value = 42`. Optimization can remove some variables from the debugger's view.

An adapter may report just `CPU#0`, identifying one CPU execution context. The adapter and its RTOS support determine the names and number of contexts. Resuming discards frames and values from that stop. Read the new context when execution pauses again.

[Zephyr threads and stacks](https://docs.zephyrproject.org/latest/kernel/services/threads/index.html) · [Message queues](https://docs.zephyrproject.org/latest/kernel/services/data_passing/message_queues.html) · [Back to Getting started](../GETTING_STARTED.en.md)

[简体中文](threads.md) | **English**
