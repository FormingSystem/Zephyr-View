# 用两个线程完成第一次消息交接

**简体中文** | [English](threads.en.md)

打开 Zephyr View 的 **编程工作室 → 并发分析 → 打开完整并发报告 → 编程草稿**。如果你想知道采样线程产生的一个数最终交给了谁，可以从「消息队列」开始。设计草稿可以先离线试，生成的工程再用工作台现有的 west 或 CMake 构建。

![采样和处理线程对同一消息队列的访问](media/studio-native-concurrency.png)

![在 VS Code 选择并发组件，查看接收函数并检查断点处的局部变量，带鼠标指引](media/thread-studio.gif)

## 先选两个线程之间传递什么

| 要解决的问题 | 选哪一项 | 运行时观察什么 |
| --- | --- | --- |
| 一个线程发送数值，另一个线程取走它 | 消息队列 | 生产者把 `uint32_t` 写入队列，消费者拿到自己的副本。示例打印 `received 42`。 |
| 一个线程完成准备，另一个线程才继续 | 信号量 | 初始计数为零，一次 give 允许一次 take。示例打印 `permit acquired`。 |
| 两个线程都会修改同一个计数器 | 互斥量 | 两个工作线程用同一把锁保护自增。输出包含 1 和 2；线程取得锁的次序由调度决定。 |

点击图上的线程选栈大小和优先级，点击队列选可容纳的消息数。试着把容量从 4 改成 8，在 **生成的工程文件 → src/main.c** 找到 `K_MSGQ_DEFINE` 的第三个参数。把创建方式切到 **运行时创建**，再找到 `main()` 中的两次 `k_thread_create()`。栈和线程控制块具有静态存储期，适合观察“内存何时分配”和“何时交给调度器”这两件事。示例在 `prj.conf` 中启用八级可抢占优先级。

## 构建，再核对源码

1. 点击 **导出示例工程**，在系统对话框里选择父目录。扩展会新建一个子目录，例如 `zephyr-threads-msgq`。选 **在新窗口打开**，已有同名工程时可换一个父目录。
2. 打开 **构建**，选择导出的应用、可用的板和构建方式。使用带 QEMU 的 SDK 时可以选 `mps2/an386`。配置并构建后，模拟器目标可在该工程的构建目录运行 `cmake --build . --target run`。在 west 工作区也可运行 `west build -d <构建目录> -t run`。
3. 在**编程工作室 → 并发分析**选择 `samples`。在「发出」一侧点 `k_msgq_put`，在「读取或等待」一侧点 `k_msgq_get`，核对接收端传入的 `&value` 与超时参数。点中央的 `samples` 可回到队列声明。选择信号量或互斥锁会分别显示给出与获取许可、释放与获取锁的位置。
4. 入口按钮定位到 `K_THREAD_DEFINE`、`k_thread_create` 或 `main`。只有 `main` 且没有并发对象的 `hello_world` 会显示空状态。遇到条件编译或函数指针时，结合目标配置与实测确认执行路径。要检查已保存源码中的中断等待或工作队列无限等待，点**打开完整并发报告 → 工程分析 → 分析当前应用**，点诊断的文件与行号复核调用。

## 用 HC32F4A0 核对队列和锁

在 Zephyr View 仓库打开 `tests/fixtures/concurrency-probe`。在**构建**页选择这个应用、提供 UYUP 板的 Zephyr 源码树和 `uyup_rpi_a/hc32f4a0pitb`，使用单独的构建目录。配置后打开**编程工作室 → 并发分析**，选择 `samples`。左边的 `produce` 经 `producer_a` 和 `producer_b` 两个注册入口写队列；右边的 `check_queue` 从 `main` 可达，负责取数。选择 `shared_lock` 可分别打开 `hold_lock` 和 `check_lock` 的加锁或解锁调用。两路生产者分别发送 0 到 31 号样本，容量为 2 的队列会让生产者和消费者反复交接。

UYUP-RPI-A-2.5 的板载调试器串口接 PA9 和 PA10。这两个引脚属于 FG2，功能 32 和 33 分别连接 **USART4 TX 和 RX**。构建后在 `zephyr.dts` 中核对 `zephyr,console` 指向 `serial@4001d800`，驱动须开启 USART4 的时钟。原板级源码 `ce7103498f56` 选择 USART1，在该版本上可通过下文的 SWD 断点读取结果。使用已修正的板级配置时，打开与板载探针 USB 序列号匹配的串口（本次为 COM6），设置 115200、8N1、无流控，再启动固件。

下面三行来自修正配置后在真机 RAM 中运行的并发程序。第一行检查 64 个样本的数量、校验和及各生产者的顺序。第二行检查另一个线程持锁时立即获取失败、释放后再次获取成功，以及空信号量按时返回。

```text
queue received=64 checksum=10592 sequence_errors=0
mutex busy=1 reacquired=1 semaphore timeout=1
ZV concurrency PASS
```

调试时可在 `main` 打印结果的行设断点，展开 `probe_result`。当 `finished` 为 1 时，这些字段与串口输出对应。

## 用调试器核实收到的数值

在消费者成功取数后的 `printk` 行设断点。启动与本次固件匹配的 VS Code 调试配置，可以使用 Cortex-Debug。目标暂停后打开 **暂停栈 → 读取线程**，依次选执行上下文、栈帧和局部变量。消息队列练习中这里应能看到 `consumer_entry` 和 `value = 42`。优化可能导致部分变量不可见。

同一目标可能只报告 `CPU#0`，这表示调试器枚举到的 CPU 上下文。上下文的名称和数量取决于适配器及 RTOS 支持。继续运行会清空这次暂停的帧和值；下次暂停需要重新读取。

[Zephyr 线程与栈](https://docs.zephyrproject.org/latest/kernel/services/threads/index.html) · [消息队列](https://docs.zephyrproject.org/latest/kernel/services/data_passing/message_queues.html) · [返回入门指南](../GETTING_STARTED.md)

**简体中文** | [English](threads.en.md)
