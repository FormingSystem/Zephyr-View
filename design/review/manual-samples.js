// Fixed specimens for the design review. These are not the SDK search index.
function manualSamples(t) {
  const memory=t('内存管理','Memory management');
  const sync=t('线程同步','Synchronization');
  const thread=t('线程与调度','Threads and scheduling');
  const waiting=t('等待时间。K_NO_WAIT 表示立即返回，K_FOREVER 表示一直等待。',
    'Wait period. K_NO_WAIT returns immediately. K_FOREVER waits indefinitely.');
  const noWait=t('中断中只能使用 K_NO_WAIT。','In an ISR, use K_NO_WAIT only.');
  const single=t('CONFIG_MULTITHREADING=n 时，所有等待参数均按 K_NO_WAIT 处理。',
    'With CONFIG_MULTITHREADING=n, every timeout is treated as K_NO_WAIT.');
  const timeout=t('等待时间耗尽。','The wait timed out.');
  const busy=t('资源不可用，调用者选择不等待。','The resource was unavailable and the caller chose not to wait.');
  const header='include/zephyr/kernel.h';
  const path='doc/kernel/';
  return {
    memory:{
      group:memory, title:t('如何选择内存分配方式','Choosing a memory allocator'),
      lead:t('给采样线程分配缓冲区，先看每帧的长度是否固定，再算一算同时有多少帧还没归还。',
        'For a sampling thread, start with frame size. Then count how many frames may be in use at the same time.'),
      terms:'内存分配 动态分配 缓冲区 内存堆 内存池 heap slab memory allocation buffer',
      source:path+'memory_management/index.rst',
      sections:[t('比较分配方式','Compare allocators'),t('按需求查接口','Choose an API'),t('计算缓冲区数量','Size the buffer pool'),t('分配与归还','Allocate and release')],
      see:['k_mem_slab_alloc','k_heap_alloc']
    },
    k_heap_alloc:{
      group:memory, title:'k_heap_alloc', source:header, line:6370,
      lead:t('从指定的堆中申请一段连续内存，适合每次大小不同的请求。',
        'Allocate a contiguous block from a heap when requests vary in size.'),
      terms:'内存堆 动态分配 可变长度 内存分配 heap variable memory allocation',
      signature:'void *k_heap_alloc(\n    struct k_heap *h,\n    size_t bytes,\n    k_timeout_t timeout)\n    __attribute_nonnull(1);',
      rule:noWait+' '+single,
      params:[['h',t('分配所用的堆。','Heap to allocate from.')],['bytes',t('申请的字节数。','Requested size in bytes.')],['timeout',waiting]],
      returns:[['void *',t('成功时返回可用内存的地址。','Address of the allocated block on success.')],['NULL',t('未能在指定时间内分配内存。','Allocation failed within the specified wait period.')]],
      example:'void *p = k_heap_alloc(&pool, bytes, K_NO_WAIT);\nif (p != NULL) {\n    consume(p, bytes);\n    k_heap_free(&pool, p);\n}',
      see:['memory','k_mem_slab_alloc']
    },
    k_mem_slab_alloc:{
      group:memory, title:'k_mem_slab_alloc', source:header, line:6182,
      lead:t('从固定块内存池取一个块。调用成功后，才能读取输出地址。',
        'Take one block from a memory slab. Read the output address only after success.'),
      terms:'内存池 固定块 内存分配 超时 内存不足 slab memory allocation timeout',
      signature:'int k_mem_slab_alloc(\n    struct k_mem_slab *slab,\n    void **mem,\n    k_timeout_t timeout);',
      rule:noWait+' '+single,
      params:[['slab',t('固定块内存池的地址。','Address of the memory slab.')],['mem',t('输出参数。成功后 *mem 指向分配的块。','Output parameter. On success, *mem points to the block.')],['timeout',waiting]],
      returns:[['0',t('已取到一个块，使用完后归还。','A block was allocated. Release it after use.')],['-ENOMEM',t('没有空闲块，调用者选择不等待。','No block was available and the caller chose not to wait.')],['-EAGAIN',timeout]],
      example:'void *frame;\nint rc = k_mem_slab_alloc(&frames, &frame, K_NO_WAIT);\nif (rc == 0) {\n    consume_frame(frame);\n    k_mem_slab_free(&frames, frame);\n}',
      see:['memory','k_heap_alloc']
    },
    mutex:{
      group:sync, title:t('互斥锁','Mutexes'), source:path+'services/synchronization/mutexes.rst',
      lead:t('多个线程要修改同一块缓冲区时，用同一把互斥锁保护读写。等待策略决定了拿不到锁时的行为。',
        'Use the same mutex to guard a buffer shared by several threads. The wait policy determines what happens when the lock is busy.'),
      terms:'互斥锁 互斥量 加锁 超时 锁竞争 同步 mutex lock timeout',
      sections:[t('选择等待策略','Choose a wait policy'),t('释放锁','Release the mutex'),t('常见误解','Common pitfall')],
      see:['k_mutex_lock','k_sem_take']
    },
    k_mutex_lock:{
      group:sync, title:'k_mutex_lock', source:header, line:3600,
      lead:t('获取互斥锁。同一线程再次加锁会立即成功，持锁计数加一。',
        'Lock a mutex. If this thread already owns it, the call succeeds immediately and increments the lock count.'),
      terms:'互斥锁 互斥量 加锁 超时 mutex lock timeout',
      signature:'__syscall int k_mutex_lock(\n    struct k_mutex *mutex,\n    k_timeout_t timeout);',
      rule:t('禁止在中断中加锁，传入 K_NO_WAIT 也不例外。锁被持有或仍有线程等待时，不得释放或复用其内存。',
        'Never lock a mutex in an ISR, even with K_NO_WAIT. Do not release or reuse its storage while the mutex is locked or has waiters.'),
      params:[['mutex',t('要获取的互斥锁地址。','Address of the mutex to lock.')],['timeout',waiting]],
      returns:[['0',t('已获得锁。每次成功加锁都需要对应一次解锁。','The lock was acquired. Match each acquisition with one unlock.')],['-EBUSY',busy],['-EAGAIN',timeout]],
      example:'int rc = k_mutex_lock(&shared_lock, K_NO_WAIT);\nif (rc == 0) {\n    update_buffer();\n    k_mutex_unlock(&shared_lock);\n}',
      see:['mutex','k_sem_take']
    },
    k_sem_take:{
      group:sync, title:'k_sem_take', source:header, line:3816,
      lead:t('获取一个信号量计数。计数为零时，是否等待由 timeout 决定。',
        'Take one semaphore count. When the count is zero, timeout controls whether the caller waits.'),
      terms:'信号量 超时 同步 中断 semaphore timeout interrupt',
      signature:'__syscall int k_sem_take(\n    struct k_sem *sem,\n    k_timeout_t timeout);',
      rule:noWait,
      params:[['sem',t('信号量地址。','Address of the semaphore.')],['timeout',waiting]],
      returns:[['0',t('已获取信号量。','Semaphore taken.')],['-EBUSY',busy],['-EAGAIN',t('等待超时，或等待期间信号量被重置。','The wait timed out or the semaphore was reset during the wait.')]],
      example:'if (k_sem_take(&ready, K_NO_WAIT) == 0) {\n    handle_ready();\n}',
      see:['mutex','k_mutex_lock']
    },
    k_thread_stack_space_get:{
      group:thread, title:'k_thread_stack_space_get', source:header, line:605,
      terms:'线程栈 栈空间 stack space',
      lead:t('当前版本没有匹配的中文摘要。可核对声明与返回码，完整约束请查阅本地头文件。',
        'Inspect the unused stack space of a thread. Check the local header for the full contract.'),
      signature:'__syscall int k_thread_stack_space_get(\n    const struct k_thread *thread,\n    size_t *unused_ptr);',
      codes:['0','-EBADF','-EPERM','-ENOTSUP','-EINVAL','-EFAULT'],
      see:['mutex','memory']
    }
  };
}
