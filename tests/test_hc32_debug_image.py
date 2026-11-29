"""Exercise HC32 probe identity and image matching without a physical target or an installed pack."""

import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, Mock, mock_open, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "extension"))
from hc32_debug_image import check_connection, compare_image, probe_candidates


class LoadSegment(dict):
    def __init__(self, address, contents):
        super().__init__(p_type="PT_LOAD", p_paddr=address, p_filesz=len(contents))
        self.contents = contents

    def data(self):
        return self.contents


class Hc32ImageTest(unittest.TestCase):
    def test_attach_opens_only_exact_uid_with_flash_unlock_disabled(self):
        aggregator = Mock()
        sessions = MagicMock()
        modules = {"pyocd.probe.aggregator": SimpleNamespace(DebugProbeAggregator=aggregator),
                   "pyocd.core.session": SimpleNamespace(Session=sessions),
                   "elftools.elf.elffile": SimpleNamespace(ELFFile=Mock())}
        options = ("image.elf", "cmsisdap:BOARD", "hc32f4a0xi", "10000000", "/project", "/project/config")
        with patch.dict(sys.modules, modules), patch("builtins.open", mock_open()), patch("hc32_debug_image.compare_image"):
            aggregator.get_all_connected_probes.return_value = [SimpleNamespace(unique_id="BOARD-B")]
            self.assertFalse(check_connection(*options)["matched"])
            sessions.assert_not_called()
            exact = SimpleNamespace(unique_id="BOARD")
            aggregator.get_all_connected_probes.return_value.append(exact)
            check_connection(*options)
            aggregator.get_all_connected_probes.assert_called_with("cmsisdap:BOARD")
            self.assertIs(sessions.call_args.args[0], exact)
            session_options = sessions.call_args.kwargs["options"]
            self.assertEqual(session_options["connect_mode"], "attach")
            self.assertFalse(session_options["auto_unlock"])
            self.assertFalse(session_options["resume_on_disconnect"])

    def test_uart_parent_must_match_before_cmsisdap_discovery(self):
        aggregator = Mock()
        aggregator.get_all_connected_probes.return_value = [
            SimpleNamespace(unique_id="BOARD-A", description="Test CMSIS-DAP"),
            SimpleNamespace(unique_id="BOARD-AB", description="Other CMSIS-DAP")]
        ports = lambda: [SimpleNamespace(device="COM8", serial_number="BOARD-A")]
        modules = {"pyocd.probe.aggregator": SimpleNamespace(DebugProbeAggregator=aggregator),
                   "serial.tools.list_ports": SimpleNamespace(comports=ports)}
        with patch.dict(sys.modules, modules):
            self.assertIn("error", probe_candidates("COM8", "BOARD-B"))
            self.assertIn("error", probe_candidates("COM9", ""))
            aggregator.get_all_connected_probes.assert_not_called()
            actual = probe_candidates("COM8", "")
            aggregator.get_all_connected_probes.assert_called_once_with("cmsisdap:BOARD-A")
            self.assertEqual([probe["unique_id"] for probe in actual["boards"]], ["BOARD-A"])

    def test_every_load_segment_matches_the_chip_and_flash(self):
        contents = bytes(range(256)) * 17
        target = Mock(spec=["read32", "read_memory_block8"])
        target.read32.return_value = 0x484404A0
        target.read_memory_block8.side_effect = lambda address, size: contents[address:address+size]
        image = Mock()
        image.iter_segments.return_value = [LoadSegment(0, contents[:4097]), LoadSegment(4200, contents[4200:])]
        self.assertEqual(compare_image(target, image), {"matched": True, "bytes": 4249})
        image.iter_segments.return_value.append(LoadSegment(0x1000, b"bad"))
        self.assertFalse(compare_image(target, image)["matched"])
        image.iter_segments.return_value = [LoadSegment(0x200000, b"x")]
        self.assertIn("outside flash", compare_image(target, image)["reason"])
        target.read32.return_value = 0
        self.assertIn("CHIPID", compare_image(target, image)["reason"])
