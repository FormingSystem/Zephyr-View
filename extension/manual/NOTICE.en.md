# Sources and license for the Chinese Zephyr manual

[简体中文](NOTICE.md) | **English**

`zh-cn.json.gz`, `api-zh-cn.json.gz` and `api-fields-zh-cn.json.gz` use Chinese translations of the [Zephyr Project documentation](https://docs.zephyrproject.org/latest/) under the [Apache License 2.0](../LICENSE).

- Copyright 2015-2026 Zephyr Project members and individual contributors.
- Copyright The Zephyr Project Contributors.
- Copyright (c) 2026 Nordic Semiconductor ASA (`services/storage/zms/zms`).

The translations come from `learning/zephyr_docs`. The `inventory.json` snapshot dated October 12, 2026 identifies version `4.5.0-rc1`. The translation project lists individual sources in `SOURCES.md`. The SDK in a workspace may differ from the translated version.

Zephyr View normalizes headings, removes site navigation, reading progress and redundant English glosses, and rewrites available chapter links as relative manual links. It replaces the dynamic Kconfig index with lookup instructions. Original English titles help match chapters. For example, `doc/kernel/memory_management/heap` corresponds to [Memory Heaps](https://docs.zephyrproject.org/latest/kernel/memory_management/heap.html).

The generator records SHA-256 fingerprints of the chapter sources and unambiguous image paths against a local Zephyr 4.5.0 checkout. A missing or different fingerprint marks the translation as reference material. The reader loads the original illustrations on demand from the current project's `doc/` directory and preserves the Chinese captions. Unavailable figures keep their descriptions. Regenerate the chapter data with `python tools/build_manual_zh.py <zephyr_docs> --zephyr-base <zephyr-source-root>`.

`api-zh-cn.json.gz` contains Chinese summaries extracted from Doxygen declarations in the same inventory. Summaries are looked up by API name. The current SDK declaration and comments determine the parameters and calling constraints.

`api-fields-zh-cn.json.gz` uses the same translated Doxygen material with calling constraints and return conditions checked and supplemented against local Zephyr 4.5.0 headers. The reader verifies the normalized source fingerprint before applying the fields. Regenerate them with `node tools/build_manual_fields_zh.cjs <zephyr_docs> <zephyr-source-root>`.

[简体中文](NOTICE.md) | **English**
