# Sources and license for the Chinese Zephyr manual

[简体中文](NOTICE.md) | **English**

`zh-cn.json.gz` and `api-zh-cn.json.gz` use Chinese translations of the [Zephyr Project documentation](https://docs.zephyrproject.org/latest/) under the [Apache License 2.0](../LICENSE).

- Copyright 2015-2026 Zephyr Project members and individual contributors.
- Copyright The Zephyr Project Contributors.
- Copyright (c) 2026 Nordic Semiconductor ASA (`services/storage/zms/zms`).

The translations come from `learning/zephyr_docs`. The `inventory.json` snapshot dated October 12, 2026 identifies version `4.5.0-rc1`. The translation project lists individual sources in `SOURCES.md`. The SDK in a workspace may differ from the translated version.

Zephyr View normalizes headings, removes site navigation, reading progress and redundant English glosses, and rewrites available chapter links as relative manual links. It retains image captions and replaces the dynamic Kconfig index with lookup instructions. Original English titles help match chapters. For example, `doc/kernel/memory_management/heap` corresponds to [Memory Heaps](https://docs.zephyrproject.org/latest/kernel/memory_management/heap.html).

`api-zh-cn.json.gz` extracts Chinese summaries by Doxygen declaration from the same inventory. Zephyr View uses them only for matching declarations in the current SDK.

[简体中文](NOTICE.md) | **English**
