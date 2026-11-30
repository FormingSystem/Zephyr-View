#include <stdint.h>

volatile uint32_t observed;
volatile uint32_t gate;

__attribute__((noinline)) static uint32_t transform(uint32_t input)
{
    volatile uint32_t result = input + 7;
    observed = result;
    return result;
}

__attribute__((noinline)) static void wait_for_gate(void)
{
    while (gate == 0) {
        __asm__ volatile ("nop");
    }
}

int main(void)
{
    observed = 0;
    gate = 0;
    transform(35);
    wait_for_gate();
    return 0;
}

void reset_handler(void)
{
    main();
    for (;;) { }
}

__attribute__((section(".vectors"), used))
const uintptr_t vectors[] = {0x20008000, (uintptr_t)reset_handler};
