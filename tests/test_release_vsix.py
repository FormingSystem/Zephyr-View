"""A preview must ship all three desktop downloads before any runner can use it."""
import importlib.util
import os
import unittest
from pathlib import Path
from unittest.mock import patch


script = Path(__file__).parent / "native" / "release_vsix.py"
spec = importlib.util.spec_from_file_location("release_vsix", script)
release_vsix = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release_vsix)

MANIFEST = {"name": "zephyr-workbench-preview", "publisher": "zephyr-workbench-preview",
            "version": "0.5.174", "displayName": "Zephyr View"}
PLATFORMS = ("Windows", "Linux", "macOS")


def select(assets, runner="Windows", preview=True):
    release = {"tag_name": "v0.5.174", "draft": False, "prerelease": preview, "assets": assets}
    sha = "a" * 40
    with patch.dict(os.environ, GITHUB_SHA=sha, RUNNER_OS=runner):
        with patch.object(release_vsix, "git_commit", return_value=sha):
            return release_vsix.release_asset({"action": "published", "release": release}, MANIFEST)


class ReleaseAssetTest(unittest.TestCase):
    def setUp(self):
        self.assets = [{"id": i, "name": f"Zephyr-View-{platform}-0.5.174.vsix", "state": "uploaded"}
                       for i, platform in enumerate(PLATFORMS, 1)]

    def test_selects_the_runner_download(self):
        for runner, asset in zip(PLATFORMS, self.assets):
            with self.subTest(runner=runner):
                self.assertEqual(select(self.assets, runner), asset)

    def test_windows_also_requires_one_uploaded_macos_package_of_the_same_version(self):
        windows, linux, mac = self.assets
        cases = {
            "missing": [],
            "duplicate": [mac, dict(mac, id=4)],
            "in progress": [dict(mac, state="starter")],
            "wrong version": [dict(mac, name="Zephyr-View-macOS-0.5.173.vsix")],
        }
        for reason, other in cases.items():
            with self.subTest(reason=reason), self.assertRaises(ValueError):
                select([windows, linux, *other])

    def test_unknown_runner_has_no_default_download(self):
        with self.assertRaises(ValueError):
            select(self.assets, "FreeBSD")

    def test_universal_download_is_only_for_stable_releases(self):
        universal = {"id": 1, "name": "zephyr-extension-0.5.174.vsix", "state": "uploaded"}
        self.assertEqual(select([universal], preview=False), universal)
        with self.assertRaises(ValueError):
            select([universal])
