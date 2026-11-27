/* SPDX-License-Identifier: Apache-2.0 */
#include <sensor_api.h>
#include <zephyr/sys/printk.h>

struct c_sensor {
    struct sample_calibration calibration;
    const struct sample_input *input;
};

int c_sensor_read(int raw)
{
    const struct sample_input sample = {.raw = raw};
    const struct c_sensor sensor = {.calibration = {.gain = 2}, .input = &sample};
    const int value = sensor.input->raw * sensor.calibration.gain;

    printk("c_sensor_read --> process: raw=%d gain=%d value=%d\n", raw,
           sensor.calibration.gain, value);
    return value;
}

int main(void)
{
    const int raw = 21;

    printk("main -> pipeline_run: raw=%d\n", raw);
    const int value = pipeline_run(raw);
    printk("main: value=%d %s\n", value, value == 43 ? "PASS" : "FAIL");
    return value == 43 ? 0 : 1;
}
