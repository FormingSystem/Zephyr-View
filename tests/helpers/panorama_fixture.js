'use strict';

// Source-navigation fixture: the repeated vector is intentional and must not be flashed.
module.exports={
  'main.c':[
    '#include "events.h"',
    'void start_irq(void);',
    'int main(void) { start_irq(); return 0; }',
    'K_MSGQ_DEFINE(samples, sizeof(int), 8, 4);'
  ].join('\n'),
  'irq.c':[
    '#include "events.h"',
    '#define ADC_LINE 18U',
    'void adc_isr(const void *arg) { int sample = 1; k_msgq_put(&samples, &sample, K_NO_WAIT); }',
    'void spare_isr(const void *arg) {}',
    'void start_irq(void) {',
    '  IRQ_CONNECT(ADC_LINE, 2, adc_isr, NULL, 0);',
    '  IRQ_CONNECT(0x12, 2, spare_isr, NULL, 0);',
    '}'
  ].join('\n'),
  'worker.c':[
    '#include "events.h"',
    'void process(int);',
    'static void read_sample(void) { int v; k_msgq_get(&samples, &v, K_FOREVER); process(v); }',
    'void worker(void *a, void *b, void *c) { while (1) read_sample(); }',
    'K_THREAD_DEFINE(consumer, 1024, worker, NULL, NULL, NULL, 5, 0, 0);'
  ].join('\n'),
  'processing.c':'void process(int value) { (void)value; }',
  'events.h':'#include <zephyr/kernel.h>\nextern struct k_msgq samples;'
};
