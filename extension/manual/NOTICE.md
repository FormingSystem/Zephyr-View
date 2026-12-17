# Zephyr 中文手册来源与许可

**简体中文** | [English](NOTICE.en.md)

`zh-cn.json.gz`、`api-zh-cn.json.gz` 和 `api-fields-zh-cn.json.gz` 使用 [Zephyr 项目文档](https://docs.zephyrproject.org/latest/)的中文译文，遵循 [Apache 许可证 2.0](../LICENSE)。

- Copyright 2015-2026 Zephyr Project members and individual contributors.
- Copyright The Zephyr Project Contributors.
- Copyright (c) 2026 Nordic Semiconductor ASA (`services/storage/zms/zms`).

译文来自 `learning/zephyr_docs`。`inventory.json` 记录了 2026 年 10 月 12 日的文档清单及版本 `4.5.0-rc1`，各页来源见 `SOURCES.md`。译文和当前工作区的 SDK 可能属于不同版本。

Zephyr View 整理了章节标题，删除原站导航、阅读进度和重复的英文说明，将可用的章节链接改为手册内的相对路径。Kconfig 动态索引改写为查询指南。英文原标题用于校验章节匹配。例如，`doc/kernel/memory_management/heap` 对应[内存堆原文](https://docs.zephyrproject.org/latest/kernel/memory_management/heap.html)。

生成手册时，以本地 Zephyr 4.5.0 源码树为参照，记录章节原文的 SHA-256 指纹和能唯一匹配的配图路径。指纹不同或无法核对时，译文仅供参考。配图按需读取当前工程 `doc/` 下的原图，保留中文图注。未收录的插图仅显示说明。可用 `python tools/build_manual_zh.py <zephyr_docs> --zephyr-base <Zephyr源码根目录>` 重新生成章节资料。

`api-zh-cn.json.gz` 按同一份清单中的 Doxygen 声明提取中文摘要。摘要按接口名查找，具体参数与调用约束以当前 SDK 的声明和注释为准。

`api-fields-zh-cn.json.gz` 由同一批 Doxygen 译文整理而成，对照本地 Zephyr 4.5.0 头文件补充调用条件和返回值说明。读入时先核对规范化后的原文指纹。可用 `node tools/build_manual_fields_zh.cjs <zephyr_docs> <Zephyr源码根目录>` 重新生成字段资料。

**简体中文** | [English](NOTICE.en.md)
