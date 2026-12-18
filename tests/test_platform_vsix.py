import json
import subprocess
import tempfile
import unittest
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

from tools.platform_vsix import METADATA, PACKAGE, build_set, check_manifest


class ReleaseRepository(unittest.TestCase):
    def test_vsix_files_stay_out_of_the_source_tree(self):
        root = Path(__file__).resolve().parents[1]
        tracked = subprocess.check_output(["git", "ls-files", "-z", "--", ":(icase)*.vsix"], cwd=root)
        self.assertFalse(tracked, "Attach VSIX files to a GitHub Release instead of committing them")
        for path in ("Zephyr-View-Windows-1.2.3.vsix", "dist/Zephyr-View-Linux-1.2.3.vsix"):
            subprocess.run(["git", "check-ignore", "--quiet", "--no-index", "--", path], cwd=root, check=True)


class PlatformPackages(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.source = Path(directory.name) / "preview.vsix"
        self.destination = self.source.parent / "platforms"
        self.manifest = {"publisher": "example", "name": "preview", "version": "1.2.3",
                         "displayName": "Zephyr View", "description": "Zephyr View · 手册"}
        self.xml = ('<PackageManifest xmlns="urn:vsix"><Metadata>'
                    '<Identity Publisher="example" Id="preview" Version="1.2.3"/>'
                    '<DisplayName>Zephyr View</DisplayName></Metadata></PackageManifest>')

    def package(self, xml):
        with ZipFile(self.source, "w", ZIP_DEFLATED) as package:
            package.writestr(METADATA, xml)
            package.writestr(PACKAGE, json.dumps(self.manifest))
            package.writestr("extension/out/main.js", b"const title = 'Zephyr View';")

    def test_platform_names_preserve_identity_and_code(self):
        self.package(self.xml)
        before = self.source.read_bytes()
        build_set(self.source, self.destination)
        self.assertEqual(before, self.source.read_bytes())
        self.assertEqual(len(list(self.destination.iterdir())), 3)
        for platform in ("Windows", "Linux", "macOS"):
            name = f"Zephyr View ({platform})"
            with ZipFile(self.destination / f"Zephyr-View-{platform}-1.2.3.vsix") as vsix:
                self.assertEqual(json.loads(vsix.read(PACKAGE)), dict(self.manifest, displayName=name))
                self.assertIn(f"<DisplayName>{name}</DisplayName>".encode(), vsix.read(METADATA))
                self.assertEqual(vsix.read("extension/out/main.js"), b"const title = 'Zephyr View';")
                self.assertEqual(vsix.getinfo("extension/out/main.js").compress_type, ZIP_DEFLATED)
                with self.assertRaises(ValueError):
                    check_manifest(vsix, self.manifest, "Zephyr View")
        with self.assertRaises(FileExistsError):
            build_set(self.source, self.destination)

    def test_invalid_inputs_leave_no_partial_set(self):
        for xml in (self.xml.replace("preview", "another"),
                    self.xml.replace("<Identity ", '<Identity TargetPlatform="win32-x64" '),
                    self.xml.replace("Zephyr View", "Another")):
            self.package(xml)
            with self.assertRaises(ValueError):
                build_set(self.source, self.destination)
            self.assertFalse(self.destination.exists())
