/* SPDX-License-Identifier: Apache-2.0 */
#ifndef UML_FIRMWARE_SENSOR_API_H
#define UML_FIRMWARE_SENSOR_API_H

struct sample_input {
    int raw;
};

struct sample_calibration {
    int gain;
};

#ifdef __cplusplus
extern "C" {
#endif

int c_sensor_read(int raw);
int pipeline_run(int raw);

#ifdef __cplusplus
}
#endif

#endif
