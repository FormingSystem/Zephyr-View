"""Build the offline Chinese API brief index from translated Doxygen summaries."""

import argparse
import gzip
import json
from pathlib import Path
import re


REFERENCE = re.compile(r"doxygen/html/(?:group__\w+|\w+_8h)\.html")
IDENTIFIER = r"([A-Za-z_][A-Za-z_0-9]*)"
ROW = re.compile(r'<a id="r_\w+"></a>')
FENCE = re.compile(r"```c\n([^`]+)\n```")
GLOSS = re.compile(r"（[A-Za-z][A-Za-z0-9 .,/，+'–-]*）")


def declaration_name(declaration):
    """Accept a single macro, tag, typedef or function prototype."""
    decl = " ".join(declaration.split()).removesuffix(";")
    if any(char in decl for char in "{};") or "#" in decl[1:]:
        return None
    if decl.startswith("#define "):
        match = re.match(r"#define +" + IDENTIFIER + r"\b", decl)
    elif decl.startswith("typedef "):
        match = re.search(r"\( *\* *" + IDENTIFIER + r" *\) *\(", decl)
        if not match and "(" not in decl:
            match = re.search(r"[\s*]" + IDENTIFIER + "$", decl)
    elif "(" not in decl:
        match = re.fullmatch(r"(?:struct|union|enum) +" + IDENTIFIER, decl)
    else:
        match = re.match(r"[\w *]+[\s*]" + IDENTIFIER + r" *\(.*\)$", decl)
    return match[1] if match else None


def brief(text):
    """Keep a complete Chinese sentence, dropping English translation glosses."""
    sentence, stop, _ = text.partition("。")
    if not stop or re.search(r"原文|译注|相关声明|声明属性|官方页面|参见|详见|参阅|https?://|[<>\[\]#|*$\\]", sentence):
        return None
    sentence = GLOSS.sub(lambda m: "" if re.search("[a-z]{2}", m[0]) else m[0], sentence)
    sentence = re.sub(r"`([^`]+)`", r"\1", sentence).strip()
    if "`" in sentence or len(sentence) > 96 or len(re.findall(r"[\u4e00-\u9fff]", sentence)) < 2:
        return None
    if re.search(r"[A-Za-z][a-z]+ [A-Za-z]{2,}", sentence):
        return None
    return sentence + stop


def summaries(text):
    # A Doxygen summary puts the declaration links either before or after
    # its description. Hand-edited headers sometimes use a heading instead.
    paragraphs = text.split("\n\n")
    for i in range(1, len(paragraphs) - 1):
        code = FENCE.fullmatch(paragraphs[i])
        if not code:
            continue
        name = declaration_name(code[1])
        if not name:
            continue
        description = paragraphs[i + 1]
        if ROW.fullmatch(paragraphs[i - 1]) and i + 2 < len(paragraphs):
            links = paragraphs[i + 2]
            if description.startswith("相关声明："):
                links, description = description, links
            if not links.startswith("相关声明：") or f"[{name}](" not in links:
                continue
        elif paragraphs[i - 1] != f"### {name}":
            continue
        summary = brief(description)
        if summary:
            yield name, summary


def build_index(root):
    root = root.resolve()
    inventory = json.loads((root / "inventory.json").read_text(encoding="utf-8-sig"))
    candidates = {}
    for record in inventory["records"]:
        path = record["path"]
        if record["status"] != "translated" or not REFERENCE.fullmatch(path):
            continue
        # The POSIX and networking APIs use the same error names for
        # different conditions. A global symbol lookup cannot disambiguate.
        if path in ("doxygen/html/errno_8h.html", "doxygen/html/group__system__errno.html"):
            continue
        page = (root / record["translation"]).resolve()
        if not page.is_relative_to(root) or page.suffix != ".md":
            raise ValueError(f"Invalid translation path: {page}")
        text = page.read_text(encoding="utf-8-sig")
        header = text.partition("\n# ")[0].splitlines()
        if ("<!-- SPDX-License-Identifier: Apache-2.0 -->" not in header or
                f"source_url: {record['source_url']}" not in header):
            continue
        for name, summary in summaries(text):
            candidates.setdefault(name, set()).add(summary)
    # A header and its topic page often repeat the same brief. Conflicting
    # definitions cannot be resolved safely by name alone.
    return {name: next(iter(values)) for name, values in candidates.items() if len(values) == 1}


def write_index(entries, output):
    if not entries:
        raise ValueError("No translated API summaries found")
    payload = json.dumps(entries, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    output.parent.mkdir(parents=True, exist_ok=True)
    with output.open("wb") as stream:
        with gzip.GzipFile(filename="", mode="wb", fileobj=stream, mtime=0) as archive:
            archive.write(payload.encode("utf-8"))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="Translation directory containing inventory.json")
    parser.add_argument("--output", type=Path, default=Path(__file__).resolve().parents[1] /
                        "extension/manual/api-zh-cn.json.gz")
    args = parser.parse_args()
    entries = build_index(args.source)
    write_index(entries, args.output)
    print(f"Wrote {len(entries)} Chinese API summaries to {args.output}")


if __name__ == "__main__":
    main()
