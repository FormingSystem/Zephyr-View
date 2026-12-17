# 内存管理

**简体中文** | [English](kernel-memory.en.md)

给采样线程选缓冲区时，先算出同时有多少帧在使用，再看每帧长度是否固定、设备能访问哪片内存。把帧指针交给处理线程后，这一帧仍占用一个缓冲区，直到处理线程归还它。

| 需求 | 先看哪个接口 | 头文件 |
| --- | --- | --- |
| [每帧长度可变](https://docs.zephyrproject.org/latest/kernel/memory_management/heap.html) | `k_heap_alloc()` | `zephyr/kernel.h` |
| [指定内存区域属性](https://docs.zephyrproject.org/latest/kernel/memory_management/shared_multi_heap.html) | `shared_multi_heap_alloc()` | `zephyr/multi_heap/shared_multi_heap.h` |
| [每帧等长，可等待空闲块](https://docs.zephyrproject.org/latest/kernel/memory_management/slabs.html) | `k_mem_slab_alloc()` | `zephyr/kernel.h` |
| [一次取多个等长块](https://docs.zephyrproject.org/latest/kernel/memory_management/sys_mem_blocks.html) | `sys_mem_blocks_alloc()` | `zephyr/sys/mem_blocks.h` |
| [按页映射内存](https://docs.zephyrproject.org/latest/kernel/memory_management/virtual_memory.html) | `k_mem_map()` | `zephyr/kernel/mm.h` |
| [保持页面驻留](https://docs.zephyrproject.org/latest/kernel/memory_management/demand_paging.html) | `k_mem_pin()` | `zephyr/kernel/mm/demand_paging.h` |

## 按需分页

在支持分页并启用 `CONFIG_DEMAND_PAGING` 的平台上，访问已换出的页面会触发缺页，线程可能要等数据从后备存储读回。采样前可用 `k_mem_page_in()` 预取下一批数据，但页面仍可能被换出。

若采样期间必须保持数据驻留，在进入关键时段前调用 `k_mem_pin(addr, size)`，结束后调用 `k_mem_unpin(addr, size)`。起始地址和长度都要按页对齐。解除固定只允许系统再次换出这些页，映射仍然有效。

## 内存堆

压缩后的帧长不固定，可在文件作用域用 `K_HEAP_DEFINE(frame_heap, 4096);` 给帧缓冲区单独留出空间。下面的线程代码申请 320 字节。若返回 `NULL`，本轮可以丢帧并记录次数。

```c
void *frame = k_heap_alloc(&frame_heap, 320, K_NO_WAIT);
if (frame != NULL) {
    /* 在此同步处理帧。 */
    k_heap_free(&frame_heap, frame);
}
```

如果多处都用系统堆，检查构建目录里 `zephyr/.config` 的 `CONFIG_HEAP_MEM_POOL_SIZE`。用 `k_malloc()` 取得的空间要交给 `k_free()`。

## 共享多堆

假设外设要求缓冲区不可缓存。启用 `CONFIG_SHARED_MULTI_HEAP` 后，平台在启动时调用 `shared_multi_heap_pool_init()`，再用 `shared_multi_heap_add()` 登记各区域的地址、大小和属性。

驱动可用 `shared_multi_heap_alloc(SMH_REG_ATTR_NON_CACHEABLE, 512)` 申请 512 字节。若返回 `NULL`，先查是否登记了匹配区域，再查其中的剩余空间。使用 DMA 时还要核对设备的寻址范围和对齐要求。传输完成后用 `shared_multi_heap_free()` 归还。

## 固定大小的内存池

每帧 128 字节，采样线程和处理线程各持有一帧，队列最多再存六个帧指针。这样需要八个块，数据区共 1024 字节。在文件作用域定义内存池，再由线程申请一个块。

```c
K_MEM_SLAB_DEFINE_STATIC(frames, 128, 8, 8);

int reserve_frame(void **frame)
{
    return k_mem_slab_alloc(&frames, frame, K_MSEC(5));
}
```

调用 `reserve_frame(&ptr)` 时，`ptr` 的类型是 `void *`。返回 0 才能使用它，等待超时返回 `-EAGAIN`。指针入队成功后由处理线程调用 `k_mem_slab_free(&frames, ptr)`，入队失败则由采样线程归还。中断中申请必须使用 `K_NO_WAIT`。

## 批量分配内存块

启用 `CONFIG_SYS_MEM_BLOCKS`，在文件作用域用 `SYS_MEM_BLOCKS_DEFINE_STATIC(pool, 128, 8, 8);` 建立八个块。分配器用缓冲区外的位图记录占用情况。下面一次申请两个块，两个地址可能不相邻。

```c
void *blocks[2];
int rc = sys_mem_blocks_alloc(&pool, 2, blocks);
if (rc == 0) {
    /* 两个块都用完后再归还。 */
    rc = sys_mem_blocks_free(&pool, 2, blocks);
}
```

如果设备要求连续缓冲区，改用 `sys_mem_blocks_alloc_contiguous()` 和 `sys_mem_blocks_free_contiguous()`。即使空闲块总数足够，也可能因找不到相邻块而得到 `-ENOMEM`。

## 虚拟内存

在支持内存管理单元且启用 `CONFIG_MMU` 的平台上，可按页申请一块可读写的内核缓冲区。下面映射两页，检查返回值，再用相同的起始地址和长度解除映射。

```c
size_t size = 2 * CONFIG_MMU_PAGE_SIZE;
void *area = k_mem_map(size, K_MEM_PERM_RW);
if (area != NULL) {
    /* 在此使用映射区。 */
    k_mem_unmap(area, size);
}
```

虚拟地址连续的两页可能对应分散的物理页。若分配失败，同时检查可用物理页和虚拟地址空间。仅扩大 `CONFIG_KERNEL_VM_SIZE` 无法增加物理内存。

**简体中文** | [English](kernel-memory.en.md)
