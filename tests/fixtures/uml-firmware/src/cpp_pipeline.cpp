/* SPDX-License-Identifier: Apache-2.0 */
#include <pipeline_types.hpp>
#include <sensor_api.h>
#include <zephyr/sys/printk.h>

class calibrated_pipeline : public sample_stage {
public:
    explicit calibrated_pipeline(const sample_ceiling &ceiling);
    int process(int raw) override;

private:
    sample_offset offset;
    const sample_ceiling &limit;
};

calibrated_pipeline::calibrated_pipeline(const sample_ceiling &ceiling)
    : offset{1}, limit(ceiling)
{
}

int calibrated_pipeline::process(int raw)
{
    printk("process -> c_sensor_read: raw=%d\n", raw);
    const int adjusted = c_sensor_read(raw) + offset.bias;
    const int value = adjusted < limit.maximum ? adjusted : limit.maximum;
    printk("process --> pipeline_run: value=%d\n", value);
    return value;
}

int pipeline_run(int raw)
{
    const sample_ceiling ceiling{50};
    calibrated_pipeline pipeline(ceiling);

    printk("pipeline_run -> process: raw=%d\n", raw);
    const int value = pipeline.process(raw);
    printk("pipeline_run --> main: value=%d\n", value);
    return value;
}
