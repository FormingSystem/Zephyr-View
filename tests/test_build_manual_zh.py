import gzip
import hashlib
import json
from pathlib import Path
import posixpath
import re
import runpy
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]
compile_manual = runpy.run_path(str(ROOT / 'tools/build_manual_zh.py'))['compile_manual']
HEAP = 'doc/kernel/memory_management/heap'


class ManualBuildTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.records = []

    def article(self, key, title, filename, body):
        url = f'https://docs.zephyrproject.org/latest/{key}.html'
        self.records.append({
            'status': 'translated', 'path': key + '.html', 'title': title,
            'translation': filename, 'source_url': url,
        })
        text = f'<!-- SPDX-License-Identifier: Apache-2.0 -->\n<!-- {url} -->\n{body}'
        (self.root / filename).write_text(text, encoding='utf-8')

    def build(self, zephyr_base=None):
        inventory = {'records': self.records, 'site_version': '4.5.0-rc1 (main/latest)'}
        (self.root / 'inventory.json').write_text(json.dumps(inventory), encoding='utf-8')
        return compile_manual(self.root, zephyr_base)

    def test_sdk_name_preserves_one_emphasis_pair_and_leaves_fences_alone(self):
        label = '**Zephyr **软件开发工具包（Software Development Kit，SDK）** 提供工具链。'
        self.article('develop/getting_started/index', 'Getting Started', 'start.md',
                     f'# 入门\n\n{label}\n\n```text\n{label}\n```')
        page = json.loads(gzip.decompress(self.build()))['pages']['doc/develop/getting_started/index']
        self.assertIn('**Zephyr 软件开发工具包（SDK）** 提供工具链。', page)
        self.assertIn(f'```text\n{label}\n```', page)

    def test_local_links_and_source_matching_without_navigation(self):
        self.article('kernel/memory_management/heap', 'Memory Heaps', 'P002.md',
                     r'# 第2章\_内存堆（Memory Heaps）')
        self.article('kernel/index', 'Kernel', 'P001.md', r"""# 第1章\_内核

原文：[Kernel](https://docs.zephyrproject.org/latest/kernel/index.html)

## 1.1\_概念（Concepts）

[Memory Heaps](P002.md#heap)
[内存堆](https://docs.zephyrproject.org/latest/kernel/memory_management/heap.html)
![示意图](images/heap.png) [开发板](other.md) [`CONFIG_HEAP`](unknown)

```c
/* [Memory Heaps](P002.md) */
k_heap_alloc(heap, size, K_NO_WAIT);
```
<!-- reading-navigation:start -->
下一章
""")
        for key in ('samples/x', 'boards/x', 'doxygen/x', 'build/dts/api/bindings/x'):
            self.records.append({'status': 'translated', 'path': key + '.html'})
        packed = self.build()
        self.records.reverse()
        self.assertEqual(packed, self.build())
        payload = json.loads(gzip.decompress(packed))
        self.assertEqual(payload['version'], '4.5.0-rc1')
        self.assertEqual(payload['titles'], {'doc/kernel/index': 'Kernel', HEAP: 'Memory Heaps'})
        self.assertEqual(payload['pages'][HEAP], '# 内存堆\n')
        page = payload['pages']['doc/kernel/index']
        self.assertTrue(page.startswith('# 内核\n\n## 概念\n'))
        self.assertEqual(page.count('[内存堆](memory_management/heap.rst)'), 2)
        self.assertIn('示意图 开发板 `CONFIG_HEAP`', page)
        self.assertIn('/* [Memory Heaps](P002.md) */\nk_heap_alloc(heap, size, K_NO_WAIT);', page)
        self.assertNotRegex(page, r'下一章|https:|原文|reading-navigation|SPDX')

    def test_reject_incorrect_source_missing_license_and_outside_paths(self):
        self.article('kernel/index', 'Kernel', 'P001.md', '# 内核')
        for field, value in [('translation', '../other.md'), ('path', 'kernel/../other.html'),
                             ('source_url', 'https://example.org')]:
            with self.subTest(field=field):
                previous = self.records[0][field]
                self.records[0][field] = value
                with self.assertRaises(ValueError):
                    self.build()
                self.records[0][field] = previous
        (self.root / 'P001.md').write_text('\n# 内核', encoding='utf-8')
        with self.assertRaisesRegex(ValueError, 'Apache-2.0'):
            self.build()

    def test_images_use_unambiguous_local_source_paths_only(self):
        key = 'kernel/index'
        self.article(key, 'Kernel', 'kernel.md', '''# 内核

![线程状态](images/thread.svg)
![本地同名](images/duplicate.png)
![外部插图](https://example.org/thread.svg)
![目录外](images/outside.svg)
![缺图](images/missing.png)
''')
        chapter = self.root / 'doc' / 'kernel'
        (chapter / 'img').mkdir(parents=True)
        for file in ['img/thread.svg', 'img/duplicate.png', 'duplicate.png', '../../outside.svg']:
            (chapter / file).write_bytes(b'')
        source = ('Kernel\n######\n\n.. image:: img/thread.svg\n'
                  '.. figure:: img/duplicate.png\n.. image:: duplicate.png\n'
                  '.. image:: ../../outside.svg\n.. image:: missing.png\n')
        origin = chapter / 'index.rst'
        origin.write_bytes(source.replace('\n', '\r\n').encode('utf-8-sig'))
        data = json.loads(gzip.decompress(self.build(self.root)))
        self.assertEqual(data['fingerprints']['doc/kernel/index'],
                         hashlib.sha256(source.encode('utf-8')).hexdigest())
        page = data['pages']['doc/kernel/index']
        self.assertEqual(re.findall(r'!\[.*?\]\((.*?)\)', page), ['img/thread.svg'])
        self.assertEqual(page.count('当前手册未收录此图'), 4)
        self.assertNotIn('example.org', page)

    def test_bundled_manual_has_localized_articles_and_internal_links(self):
        packed = (ROOT / 'extension/manual/zh-cn.json.gz').read_bytes()
        data = json.loads(gzip.decompress(packed))
        pages = data['pages']
        self.assertEqual(pages.keys(), data['titles'].keys())
        self.assertEqual(data['titles'][HEAP], 'Memory Heaps')
        self.assertTrue(pages[HEAP].startswith('# 内存堆\n'))
        self.assertIn('k_heap_alloc', pages[HEAP])
        self.assertRegex(data['fingerprints'][HEAP], r'^[0-9a-f]{64}$')
        self.assertIn('![官方线程状态图](thread_states.svg)', pages['doc/kernel/services/threads/index'])
        self.assertIn('[arch](module/arch.rst)', pages['doc/build/cmake-ref/index'])
        for key, body in pages.items():
            self.assertRegex(body.partition('\n')[0], r'^# .*[\u3400-\u9fff]', key)
            self.assertNotRegex(body, r'reading-navigation:|file:///|对应官方文档源码：', key)
            self.assertNotIn(str(ROOT), body)
            for link in re.findall(r'\]\(([^()\s]+\.rst)\)', body):
                target = posixpath.normpath(posixpath.join(posixpath.dirname(key), link[:-4]))
                self.assertIn(target, pages.keys(), key)


if __name__ == '__main__':
    unittest.main()
