/* SPDX-License-Identifier: Apache-2.0 */
#ifndef CONCURRENCY_PROBE_SAMPLE_H
#define CONCURRENCY_PROBE_SAMPLE_H

#ifdef __cplusplus
extern "C" {
#endif

/** Encode the producer and its sequence number into a reproducible test value. */
unsigned int sample_value(unsigned int producer, unsigned int sequence);

#define SAMPLE_VALUE(producer, sequence) sample_value(producer, sequence)

#ifdef __cplusplus
}
#endif
#endif
