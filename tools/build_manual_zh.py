"""Build the offline Zephyr manual from a translated documentation inventory."""

import argparse
import gzip
import hashlib
import io
import json
from pathlib import Path
import posixpath
import re
from urllib.parse import unquote, urlsplit

# Source-tree articles only. Generated API, board, sample and search pages
# have no corresponding checkout chapter for a reader to open.
SECTIONS = {
    'build', 'contribute', 'develop', 'hardware', 'intro', 'introduction', 'kernel',
    'project', 'releases', 'safety', 'security', 'services', 'templates',
}
ROOTS = {'LICENSING', 'glossary', 'index', 'kconfig'}
SITE = 'https://docs.zephyrproject.org/latest/'
CHINESE = re.compile(r'[\u3400-\u9fff]')
NUMBER = re.compile(r'^(?:(?:第\d+章|\d+(?:\.\d+)+)\\?_|\d+\.\s+)\s*')
GLOSS = re.compile(r'（([A-Za-z][a-zA-Z0-9 /.,:’+?&\'"-]*)(?:，([A-Z][A-Z0-9-]*))?）')
INLINE = re.compile(
    r'(?P<code>`+)(?:(?!(?P=code)).)+?(?P=code)'
    r'|(?P<image>!)?\[(?P<label>(?:[^\[\]\n]|\[[^\[\]\n]*\])*)\]'
    r'\((?P<href>(?:[^()\n]|\([^()\n]*\))+)\)'
)
FENCE = re.compile(r'^\s*(`{3,}|~{3,})')
NAVIGATION = re.compile(r'^#{2,6} (?:原文相关链接|原文外链核对|原文相关参考|译注)$')
PICTURE = re.compile(
    r'^[ \t]*\.\. (?:image|figure)::[ \t]+([a-zA-Z0-9./_~-]+\.(?:svg|png|gif|jpe?g|webp))[ \t]*$',
    re.IGNORECASE | re.MULTILINE,
)

# The translation of the dynamic Kconfig site is a table of links to 437
# separate books. Keep the lookup instructions instead of dead book links.
KCONFIG = """# Kconfig 配置项

在手册中搜索完整的配置名，例如 `CONFIG_HEAP_MEM_POOL_SIZE`。查看配置项的帮助、类型、依赖和默认值时，先核对当前应用及开发板。

同一符号可以在多个位置定义。检查配置来源时，要结合各定义所在的菜单和生效条件，区分 `select` 和 `imply` 对取值的影响。

参阅[配置系统](build/kconfig/index.rst)和[追踪配置值来源](build/kconfig/tracing.rst)。
"""


def entries(inventory):
    for item in inventory['records']:
        url = item['path']
        if not url.endswith('.html') or item['status'] != 'translated':
            continue
        key = url[:-5]
        if key.split('/')[0] not in SECTIONS and key not in ROOTS:
            continue
        if key.startswith(('build/dts/api/bindings', 'build/dts/api/compatibles')):
            continue
        if posixpath.normpath(key) != key or '\\' in key:
            raise ValueError(f'Invalid chapter path {url}')
        yield key, item


def load_text(root, item):
    filename = item['translation']
    path = (root / filename).resolve()
    if not path.is_relative_to(root) or path.suffix != '.md':
        raise ValueError(f'Expected a Markdown file inside the translation directory: {filename}')
    text = path.read_text(encoding='utf-8-sig')
    header, separator, body = text.partition('\n# ')
    if not separator or '<!-- SPDX-License-Identifier: Apache-2.0 -->' not in header:
        raise ValueError(f'Missing Apache-2.0 declaration or article heading in {filename}')
    if item['source_url'] != SITE + item['path'] or item['source_url'] not in text:
        raise ValueError(f'Unexpected article source in {filename}')
    return body.split('<!-- reading-navigation:start -->', 1)[0]


def trim_gloss(match):
    # Drop redundant English explanations, retaining abbreviations and names.
    words, acronym = match.groups()
    if acronym:
        return f'（{acronym}）'
    if re.fullmatch(r'[A-Z0-9+-]+|[A-Za-z]+\d[\w.+-]*', words):
        return match.group()
    return ''


def heading(key, raw):
    title = GLOSS.sub(trim_gloss, NUMBER.sub('', raw)).strip().replace(r'\_', '_')
    title = title.removesuffix('入口').replace('C加加', 'C++').replace('工作草案，Working Draft', '工作草案')
    if CHINESE.search(title):
        return title
    for prefix, label in (
        ('build/cmake-ref/module/', 'CMake 模块'),
        ('build/cmake-ref/variable/', 'CMake 变量'),
        ('build/cmake-ref/prop_tgt/', 'CMake 目标属性'),
        ('develop/manifest/external/', '外部模块'),
        ('develop/toolchains/', '工具链'),
        ('develop/tools/', '开发工具'),
        ('security/vulnerabilities/', '漏洞记录'),
        ('security/standards/', '安全标准'),
    ):
        if key.startswith(prefix):
            return f'{label} {title}'
    if title.endswith('_Shell'):
        return title[:-6] + ' 命令行'
    return f'{title} 使用指南'


def chapter_source(doc, key):
    """Keep only a normalized fingerprint and unambiguous checkout image paths."""
    chapter = (doc / (key + '.rst')).resolve()
    if not chapter.is_relative_to(doc) or not chapter.is_file():
        return None, {}
    source = chapter.read_text(encoding='utf-8-sig')
    digest = hashlib.sha256(source.encode('utf-8')).hexdigest()
    images = {}
    for link in PICTURE.findall(source):
        base = doc if link.startswith('/') else chapter.parent
        image = (base / link.lstrip('/')).resolve()
        if not image.is_relative_to(doc) or not image.is_file():
            continue
        # Sphinx flattens the image directory. Two different diagrams can have
        # the same basename, so never use order alone to choose between them.
        name = posixpath.basename(link)
        if images.setdefault(name, link) != link:
            images[name] = None
    return digest, images


def rewrite_links(key, filename, titles, paths, images):
    def replace(match):
        if match['code']:
            return match.group()
        label = GLOSS.sub(trim_gloss, match['label'].strip())
        link = match['href'].strip('<>')
        relative = unquote(link.split('#')[0])
        if match['image']:
            # The reader resolves this path against the current workspace.
            # Translation-project paths and external URLs never reach the UI.
            if images is None:
                return label
            src = images.get(posixpath.basename(relative))
            if src and not re.search(r'[:\\]', relative) and not relative.startswith('/'):
                return f'![{label}]({src})'
            return f'{label}（当前手册未收录此图）'
        if link.startswith(SITE):
            target = unquote(urlsplit(link).path.removeprefix('/latest/')).removesuffix('.html')
        else:
            local = posixpath.normpath(posixpath.join(posixpath.dirname(filename), relative))
            target = paths.get(local)
        # A configuration name or C identifier is more specific than the
        # linked page title. Keep it intact for symbol lookup.
        identifier = label.startswith('`') or re.fullmatch(r'[\w.-]+(?:\(\))?', label)
        if target == 'kconfig' and 'CONFIG_' in label:
            return label
        if target in titles:
            if not identifier and not CHINESE.search(label):
                label = titles[target]
            # The original Sphinx anchors need not exist in the translation.
            if target != key:
                path = posixpath.relpath(target + '.rst', posixpath.dirname(key))
                return f'[{label}]({path})'
        elif not identifier and not CHINESE.search(label) and relative.endswith('.md'):
            caption = re.sub(r'^P\d+_', '', posixpath.basename(relative)[:-3])
            if CHINESE.search(caption):
                return GLOSS.sub(trim_gloss, caption)
        return label

    return replace


def render(body, title, replace):
    lines = [f'# {title}', '']
    fence = skip = None
    for line in body.splitlines()[1:]:
        if fence:
            if not skip:
                lines.append(line)
            if line.strip().startswith(fence) and not line.strip().strip(fence[0]):
                fence = None
            continue
        start = FENCE.match(line)
        if start:
            fence = start[1]
            if not skip:
                lines.append(line)
            continue
        if line.startswith('##'):
            level, _, label = line.partition(' ')
            line = level + ' ' + NUMBER.sub('', label)
            if skip and len(level) <= skip:
                skip = None
            if NAVIGATION.fullmatch(line):
                skip = len(level)
        if skip or line.startswith(('原文：', '<!--', '[返回官方参考库]', '对应官方文档源码：',
                                    '本仓库的对应源码可用于跟踪', '> 译注——源码跟踪：')):
            continue
        if re.fullmatch(r'\s*(?:[-*] )?<a id="[^"]*"></a>\s*', line):
            continue
        if line.startswith('> 译注') and re.search(r'翻译|译文|本地|原页|本项目|本次|参考册|HC32|当前系统', line):
            continue
        line = re.sub(r'（Main Tree，[^）]*）', '', line)
        line = line.replace('（Not-Recently-Used，最近未使用）', '（最近未使用）')
        line = GLOSS.sub(trim_gloss, INLINE.sub(replace, line)).rstrip()
        # The getting-started translation has a third delimiter inside the SDK name.
        if line.startswith('**Zephyr **软件开发工具包（SDK）**'):
            line = line.replace('**Zephyr **软件开发工具包', '**Zephyr 软件开发工具包', 1)
        if not CHINESE.search(line) and '`' not in line and '|' not in line:
            # Chapter paths (e.g. cmake-ref/module/arch.rst) are not prose.
            visible = INLINE.sub(lambda m: m['label'] or '', line)
            if len(re.findall(r'[A-Za-z]{3,}', visible)) >= 4:
                continue
        if line or lines[-1]:
            lines.append(line)
    while len(lines) > 1 and lines[-1] in ('', '---'):
        lines.pop()
    return '\n'.join(lines) + '\n'


def compile_manual(root, zephyr_base=None):
    root = root.resolve()
    inventory = json.loads((root / 'inventory.json').read_text(encoding='utf-8-sig'))
    records = dict(entries(inventory))
    if not records:
        raise ValueError('No translated chapters in inventory')
    articles = {key: load_text(root, item) for key, item in records.items()}
    titles = {key: heading(key, body.partition('\n')[0]) for key, body in articles.items()}
    paths = {item['translation']: key for key, item in records.items()}
    doc = (zephyr_base / 'doc').resolve() if zephyr_base else None
    if doc and not doc.is_dir():
        raise ValueError('Expected a Zephyr source tree with a doc directory')
    pages = {}
    fingerprints = {}
    for key, body in articles.items():
        digest, images = chapter_source(doc, key) if doc else (None, None)
        if digest:
            fingerprints['doc/' + key] = digest
        replace = rewrite_links(key, records[key]['translation'], titles, paths, images)
        pages['doc/' + key] = KCONFIG if key == 'kconfig' else render(body, titles[key], replace)
    manual = {
        'version': inventory['site_version'].split()[0],
        'titles': {'doc/' + key: item['title'] for key, item in records.items()},
        'fingerprints': fingerprints,
        'pages': pages,
    }
    payload = json.dumps(manual, ensure_ascii=False, sort_keys=True, separators=(',', ':'))
    output = io.BytesIO()
    with gzip.GzipFile(fileobj=output, mode='wb', mtime=0, compresslevel=9) as archive:
        archive.write(payload.encode('utf-8'))
    return output.getvalue()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('directory', type=Path, help='Translation directory containing inventory.json')
    parser.add_argument('--zephyr-base', type=Path, required=True,
                        help='Reference Zephyr checkout for source fingerprints and local image paths')
    parser.add_argument('--output', type=Path, default=Path(__file__).resolve().parents[1] /
                        'extension/manual/zh-cn.json.gz')
    args = parser.parse_args()
    result = compile_manual(args.directory, args.zephyr_base)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_bytes(result)


if __name__ == '__main__':
    main()
