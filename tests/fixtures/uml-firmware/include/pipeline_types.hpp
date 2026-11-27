/* SPDX-License-Identifier: Apache-2.0 */
#ifndef UML_FIRMWARE_PIPELINE_TYPES_HPP
#define UML_FIRMWARE_PIPELINE_TYPES_HPP

class sample_stage {
public:
    virtual int process(int raw) = 0;
};

struct sample_offset {
    int bias;
};

struct sample_ceiling {
    int maximum;
};

#endif
