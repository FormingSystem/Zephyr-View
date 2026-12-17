# Memory management

[简体中文](kernel-memory.md) | **English**

To size a sampling buffer, count how many frames can be in use at once. Then check whether their lengths vary and which memory regions the device can access. A frame still occupies a buffer after the sampling thread passes its pointer to the processing thread. The buffer becomes available when the processing thread releases it.

| Requirement | Start with | Header |
| --- | --- | --- |
| [Variable frame lengths](https://docs.zephyrproject.org/latest/kernel/memory_management/heap.html) | `k_heap_alloc()` | `zephyr/kernel.h` |
| [A specific memory attribute](https://docs.zephyrproject.org/latest/kernel/memory_management/shared_multi_heap.html) | `shared_multi_heap_alloc()` | `zephyr/multi_heap/shared_multi_heap.h` |
| [Fixed-size frames with a wait for a free block](https://docs.zephyrproject.org/latest/kernel/memory_management/slabs.html) | `k_mem_slab_alloc()` | `zephyr/kernel.h` |
| [Several equal-sized blocks at once](https://docs.zephyrproject.org/latest/kernel/memory_management/sys_mem_blocks.html) | `sys_mem_blocks_alloc()` | `zephyr/sys/mem_blocks.h` |
| [Page mappings](https://docs.zephyrproject.org/latest/kernel/memory_management/virtual_memory.html) | `k_mem_map()` | `zephyr/kernel/mm.h` |
| [Pages that must stay resident](https://docs.zephyrproject.org/latest/kernel/memory_management/demand_paging.html) | `k_mem_pin()` | `zephyr/kernel/mm/demand_paging.h` |

## Demand paging

On platforms that support paging and have `CONFIG_DEMAND_PAGING` enabled, accessing an evicted page triggers a page fault. The thread may have to wait for data to return from the backing store. Before sampling, use `k_mem_page_in()` to prefetch the next batch of data. Those pages remain eligible for eviction.

If the data must stay resident throughout sampling, call `k_mem_pin(addr, size)` before the critical interval and `k_mem_unpin(addr, size)` afterwards. Both the address and the size must be page-aligned. Unpinning makes the pages eligible for eviction again and leaves the mapping intact.

## Memory heaps

Compressed frames can vary in length. Use `K_HEAP_DEFINE(frame_heap, 4096);` at file scope to reserve a dedicated heap for frame buffers. This thread requests 320 bytes. If the call returns `NULL`, the thread can drop the frame and increment a counter.

```c
void *frame = k_heap_alloc(&frame_heap, 320, K_NO_WAIT);
if (frame != NULL) {
    /* Process the frame synchronously here. */
    k_heap_free(&frame_heap, frame);
}
```

If several components share the system heap, check `CONFIG_HEAP_MEM_POOL_SIZE` in the build directory's `zephyr/.config`. Release memory obtained from `k_malloc()` with `k_free()`.

## Shared multi-heap

Suppose a peripheral requires a non-cacheable buffer. With `CONFIG_SHARED_MULTI_HEAP` enabled, the platform calls `shared_multi_heap_pool_init()` at startup and records the address, size and attribute of each region with `shared_multi_heap_add()`.

The driver can request 512 bytes with `shared_multi_heap_alloc(SMH_REG_ATTR_NON_CACHEABLE, 512)`. If it returns `NULL`, check that a matching region was registered and has enough space. For DMA, also check which addresses the device can reach and what alignment it requires. Release the buffer with `shared_multi_heap_free()` once the transfer completes.

## Memory slabs

Each frame occupies 128 bytes. The sampling and processing threads each hold one frame, and the queue holds up to six more frame pointers. That takes eight blocks, or 1024 bytes of buffer space. Define the slab at file scope and request a block from a thread.

```c
K_MEM_SLAB_DEFINE_STATIC(frames, 128, 8, 8);

int reserve_frame(void **frame)
{
    return k_mem_slab_alloc(&frames, frame, K_MSEC(5));
}
```

Declare `ptr` as `void *` and call `reserve_frame(&ptr)`. Use it only if the call returns 0. A timeout returns `-EAGAIN`. Once the pointer enters the queue, the processing thread takes responsibility for calling `k_mem_slab_free(&frames, ptr)`. If enqueueing fails, the sampling thread releases the block. An interrupt handler must use `K_NO_WAIT` when allocating.

## Memory block allocator

Enable `CONFIG_SYS_MEM_BLOCKS` and declare eight blocks with `SYS_MEM_BLOCKS_DEFINE_STATIC(pool, 128, 8, 8);` at file scope. The allocator tracks occupied blocks in a bitmap outside the buffer. This request returns two blocks whose addresses may be far apart.

```c
void *blocks[2];
int rc = sys_mem_blocks_alloc(&pool, 2, blocks);
if (rc == 0) {
    /* Release the blocks once both are idle. */
    rc = sys_mem_blocks_free(&pool, 2, blocks);
}
```

If the device requires a contiguous buffer, use `sys_mem_blocks_alloc_contiguous()` and `sys_mem_blocks_free_contiguous()`. A request can return `-ENOMEM` when enough blocks are free but no adjacent set is large enough.

## Virtual memory

On a platform with a memory management unit and `CONFIG_MMU` enabled, request a read-write kernel buffer in whole pages. This example maps two pages, checks the result and unmaps the region using the original address and size.

```c
size_t size = 2 * CONFIG_MMU_PAGE_SIZE;
void *area = k_mem_map(size, K_MEM_PERM_RW);
if (area != NULL) {
    /* Use the mapped region here. */
    k_mem_unmap(area, size);
}
```

Adjacent virtual pages may occupy separate physical frames. If the mapping fails, check both free physical frames and the available virtual address space. Increasing `CONFIG_KERNEL_VM_SIZE` alone cannot add physical memory.

[简体中文](kernel-memory.md) | **English**
