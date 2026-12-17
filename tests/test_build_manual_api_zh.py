import gzip
import json
from pathlib import Path
import runpy
import tempfile
import unittest


repo = Path(__file__).resolve().parents[1]
builder = runpy.run_path(str(repo / "tools/build_manual_api_zh.py"))
build_index = builder["build_index"]
write_index = builder["write_index"]


def row(name, declaration, description, links_first=True):
    links = f"相关声明：[size_t](types.md)、[{name}](#id)。"
    parts = [links, description] if links_first else [description, links]
    return '\n\n'.join(['<a id="r_ga123"></a>', f"```c\n{declaration}\n```", *parts])


class ManualApiBriefs(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.records = []

    def page(self, filename, rows, license_id="Apache-2.0", status="translated"):
        path = "doxygen/html/" + filename
        url = "https://docs.zephyrproject.org/latest/" + path
        translation = f"接口{len(self.records)}.md"
        self.records.append({"path": path, "source_url": url, "translation": translation, "status": status})
        header = f"---\nsource_url: {url}\n---\n\n<!-- SPDX-License-Identifier: {license_id} -->\n\n# 接口"
        (self.root / translation).write_text("\n\n".join([header, *rows]), encoding="utf-8")

    def build(self):
        (self.root / "inventory.json").write_text(json.dumps({"records": self.records}), encoding="utf-8")
        return build_index(self.root)

    def test_match_declared_identifiers_and_keep_the_first_chinese_sentence(self):
        self.page("kernel_8h.html", [
            row("k_mutex", "struct k_mutex", "内核互斥量结构（Kernel Mutex Structure）。"),
            row("k_mutex_lock", "int k_mutex_lock(struct k_mutex *mutex, k_timeout_t timeout)", "锁定互斥量。等待时间由 `timeout` 指定。"),
            row("K_MUTEX_DEFINE", "#define K_MUTEX_DEFINE(name)", "静态定义并初始化互斥量（Mutex）。"),
            row("ready_cb_t", "typedef void(* ready_cb_t) (int rc)", "在服务就绪时调用的回调类型。", False),
            row("gpio_pin_t", "typedef uint8_t gpio_pin_t", "表示 `GPIO` 引脚编号。"),
            "### adc_read\n\n```c\nint adc_read(const struct device *dev,\n const struct adc_sequence *sequence);\n```\n\n设置读取请求。",
        ])
        self.assertEqual(self.build(), {
            "k_mutex": "内核互斥量结构。", "k_mutex_lock": "锁定互斥量。",
            "K_MUTEX_DEFINE": "静态定义并初始化互斥量。", "ready_cb_t": "在服务就绪时调用的回调类型。",
            "gpio_pin_t": "表示 GPIO 引脚编号。", "adc_read": "设置读取请求。",
        })

    def test_skip_unmatched_examples_untranslated_text_metadata_and_ambiguous_names(self):
        self.page("group__gpio.html", [
            row("other", "int bad(void)", "名称不符。"),
            row("example", "void example(void) { call(); }", "仅为范例。"),
            row("english", "void english(void)", "Read a pin."),
            row("link", "int link(void)", "参考[外部说明](x.md)。"),
            row("quoted", "struct quoted", "原文说明为旧版结构体。"),
            row("attr", "void attr(void)", "声明属性：inline、static。"),
            row("alias", "struct alias", "设备配置。"),
            row("missing", "int missing(void)", ""),
            row("unique", "int unique(void)", "读取引脚。"),
        ])
        self.page("driver_8h.html", [row("alias", "int alias(void)", "配置设备。")])
        self.page("group__other.html", [row("unique", "int unique(void)", "读取引脚。")])
        self.assertEqual(self.build(), {"unique": "读取引脚。"})

    def test_skip_other_page_types_licenses_and_pending_translations(self):
        rows = [row("sample", "int sample(void)", "读取样本。")]
        self.page("group__wrong.html", rows, license_id="Apache-2.0 AND BSD-3-Clause")
        self.page("group__pending.html", rows, status="pending")
        self.page("driver_8h_source.html", rows)
        self.page("structdevice.html", rows)
        self.page("group__mismatch.html", rows)
        self.records[-1]["source_url"] += "#mismatch"
        self.assertEqual(self.build(), {})
        self.records[-1]["translation"] = "../outside.md"
        with self.assertRaises(ValueError):
            self.build()

    def test_output_is_reproducible_and_empty_generation_preserves_existing_data(self):
        entries = {"lock": "加锁。", "free": "释放。"}
        first, second = self.root / "one.gz", self.root / "two.gz"
        write_index(entries, first)
        write_index(dict(reversed(entries.items())), second)
        with self.assertRaises(ValueError):
            write_index({}, second)
        self.assertEqual(first.read_bytes(), second.read_bytes())
        self.assertEqual(json.loads(gzip.decompress(first.read_bytes())), entries)

    def test_packaged_briefs_are_chinese_plain_text(self):
        data = (repo / "extension/manual/api-zh-cn.json.gz").read_bytes()
        entries = json.loads(gzip.decompress(data))
        for name in ["k_mutex", "k_mutex_lock", "K_MUTEX_DEFINE", "k_msgq_put", "gpio_pin_set", "i2c_read"]:
            self.assertIn(name, entries)
        for name, sentence in entries.items():
            self.assertRegex(name, r"^[A-Za-z_][A-Za-z_0-9]*$")
            self.assertRegex(sentence, r"[\u4e00-\u9fff]")
            self.assertNotRegex(sentence, r"[`#<>\[\]*\\\n]|原文|译注|声明属性")
            self.assertLessEqual(len(sentence), 97)
