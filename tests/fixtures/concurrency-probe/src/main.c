/* SPDX-License-Identifier: Apache-2.0 */
#include <errno.h>
#include <stdint.h>
#include <zephyr/kernel.h>
#include <zephyr/sys/printk.h>
#include "sample.h"

enum { SAMPLES = 32, PRODUCERS = 2 };

struct sample {
    unsigned int producer;
    unsigned int sequence;
    unsigned int value;
};

/** Single writer (main). The debugger can inspect all fields once finished is set. */
volatile struct {
    unsigned int received;
    unsigned int checksum;
    unsigned int sequence_errors;
    int mutex_busy;
    int mutex_reacquired;
    int semaphore_timed_out;
    int passed;
    int finished;
} probe_result;

K_MSGQ_DEFINE(samples, sizeof(struct sample), 2, 4);
K_MUTEX_DEFINE(shared_lock);
K_SEM_DEFINE(lock_held, 0, 1);
K_SEM_DEFINE(release_lock, 0, 1);
K_SEM_DEFINE(lock_released, 0, 1);

/** Each producer emits its own ordered stream through the two-slot queue. */
static void produce(void *identity, void *unused2, void *unused3)
{
    unsigned int producer = (uintptr_t)identity;

    for (unsigned int seq = 0; seq < SAMPLES; ++seq) {
        struct sample item = { producer, seq, SAMPLE_VALUE(producer, seq) };

        if (k_msgq_put(&samples, &item, K_SECONDS(2)) != 0) {
            return;
        }
    }
}

/** Hold the mutex until main has tried to acquire it. */
static void hold_lock(void *unused1, void *unused2, void *unused3)
{
    if (k_mutex_lock(&shared_lock, K_FOREVER) == 0) {
        k_sem_give(&lock_held);
        (void)k_sem_take(&release_lock, K_SECONDS(5));
        k_mutex_unlock(&shared_lock);
        k_sem_give(&lock_released);
    }
}

K_THREAD_DEFINE(producer_a, 1024, produce, (void *)0, NULL, NULL, 5, 0, 0);
K_THREAD_DEFINE(producer_b, 1024, produce, (void *)1, NULL, NULL, 5, 0, 0);
K_THREAD_DEFINE(lock_owner, 1024, hold_lock, NULL, NULL, NULL, 4, 0, 0);

static void check_queue(void)
{
    unsigned int next[PRODUCERS] = { 0 };

    for (unsigned int i = 0; i < SAMPLES * PRODUCERS; ++i) {
        struct sample item;

        if (k_msgq_get(&samples, &item, K_SECONDS(2)) != 0) {
            break;
        }
        ++probe_result.received;
        probe_result.checksum += item.value;
        if (item.producer >= PRODUCERS) {
            ++probe_result.sequence_errors;
            continue;
        }
        if (item.sequence != next[item.producer]++ || item.sequence >= SAMPLES ||
            item.value != (item.producer + 1U) * 100U + item.sequence) {
            ++probe_result.sequence_errors;
        }
    }
}

static void check_lock(void)
{
    if (k_sem_take(&lock_held, K_SECONDS(2)) != 0) {
        return;
    }
    int result = k_mutex_lock(&shared_lock, K_NO_WAIT);
    probe_result.mutex_busy = result == -EBUSY;
    if (result == 0) {
        k_mutex_unlock(&shared_lock);
    }
    k_sem_give(&release_lock);
    if (k_sem_take(&lock_released, K_SECONDS(2)) == 0 &&
        k_mutex_lock(&shared_lock, K_NO_WAIT) == 0) {
        probe_result.mutex_reacquired = 1;
        k_mutex_unlock(&shared_lock);
    }
    probe_result.semaphore_timed_out = k_sem_take(&lock_held, K_MSEC(10)) == -EAGAIN;
}

int main(void)
{
    check_lock();
    check_queue();
    probe_result.passed = probe_result.received == 64 && probe_result.checksum == 10592 &&
                          probe_result.sequence_errors == 0 && probe_result.mutex_busy &&
                          probe_result.mutex_reacquired && probe_result.semaphore_timed_out;
    probe_result.finished = 1;
    printk("queue received=%u checksum=%u sequence_errors=%u\n",
           probe_result.received, probe_result.checksum, probe_result.sequence_errors);
    printk("mutex busy=%d reacquired=%d semaphore timeout=%d\n",
           probe_result.mutex_busy, probe_result.mutex_reacquired, probe_result.semaphore_timed_out);
    printk("ZV concurrency %s\n", probe_result.passed ? "PASS" : "FAIL");
    return probe_result.passed ? 0 : 1;
}
