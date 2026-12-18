"""Create a complete GitHub preview set from one unsigned, portable VSCE build."""
import argparse
import json
import re
import tempfile
from copy import copy
from pathlib import Path
from xml.etree import ElementTree
from zipfile import ZipFile


PLATFORMS = ("Windows", "Linux", "macOS")
PACKAGE = "extension/package.json"
METADATA = "extension.vsixmanifest"


def filename(version, platform):
    if platform not in PLATFORMS or not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?", version):
        raise ValueError("Invalid VSIX platform or version")
    return f"Zephyr-View-{platform}-{version}.vsix"


def display_name(manifest, platform):
    return f"{manifest['displayName']} ({platform})"


def check_manifest(archive, manifest, expected_name):
    packaged = json.loads(archive.read(PACKAGE))
    metadata = ElementTree.fromstring(archive.read(METADATA)).find("{*}Metadata")
    identity = metadata.find("{*}Identity").attrib
    if identity.get("TargetPlatform"):
        raise ValueError("The build must support all CPU architectures")
    for field, attribute in (("name", "Id"), ("publisher", "Publisher"), ("version", "Version")):
        if manifest[field] != packaged[field] or manifest[field] != identity[attribute]:
            raise ValueError(f"Inconsistent extension {field}")
    if packaged["displayName"] != expected_name or metadata.findtext("{*}DisplayName") != expected_name:
        raise ValueError(f"Expected display name {expected_name}")


def build_set(source, destination):
    """Publish the directory only once all three variants pass validation."""
    if destination.exists():
        raise FileExistsError(destination)
    destination.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(source) as original, tempfile.TemporaryDirectory(dir=destination.parent) as temporary:
        manifest = json.loads(original.read(PACKAGE))
        entries = original.namelist()
        if any(path.lower().startswith(("_xmlsignatures/", "package/services/digital-signature/")) for path in entries):
            raise ValueError("Build the platform packages before signing")
        if manifest["displayName"] != "Zephyr View" or len(entries) != len(set(entries)):
            raise ValueError("Expected an unlabelled Zephyr View VSIX with unique entries")
        check_manifest(original, manifest, manifest["displayName"])
        output = Path(temporary) / "packages"
        output.mkdir()
        for platform in PLATFORMS:
            name = display_name(manifest, platform)
            path = output / filename(manifest["version"], platform)
            # Only the two display names change. Keep the extension ID, code,
            # permissions and resources from the same tested portable build.
            with ZipFile(path, "x") as package:
                for item in original.infolist():
                    data = original.read(item)
                    if item.filename == PACKAGE:
                        data = json.dumps({**manifest, "displayName": name}, ensure_ascii=False, indent=2).encode()
                    elif item.filename == METADATA:
                        data = data.replace(b"<DisplayName>Zephyr View</DisplayName>",
                                            f"<DisplayName>{name}</DisplayName>".encode())
                    package.writestr(copy(item), data)
            with ZipFile(path) as package:
                check_manifest(package, manifest, name)
        output.rename(destination)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="Unsigned VSIX produced by vsce package")
    parser.add_argument("destination", type=Path, help="New directory for the three preview downloads")
    args = parser.parse_args()
    build_set(args.source, args.destination)
    for package in sorted(args.destination.glob("*.vsix")):
        print(package)
