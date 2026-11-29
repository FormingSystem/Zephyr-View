/* SPDX-License-Identifier: Apache-2.0 */
#include "sample.h"

unsigned int sample_value(unsigned int producer, unsigned int sequence)
{
    return (producer + 1U) * 100U + sequence;
}
