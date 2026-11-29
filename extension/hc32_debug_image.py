"""Read flash over SWD and compare the selected ELF's load image before a debug attach."""

import json
import sys

def probe_candidates(port, expected):
    """Resolve the UART via OS USB metadata, then query only the CMSIS-DAP backend."""
    from pyocd.probe.aggregator import DebugProbeAggregator

    serial_uid = ""
    if port:
        from serial.tools.list_ports import comports
        entry = next((item for item in comports() if item.device == port or
                      (sys.platform == "win32" and item.device.casefold() == port.casefold())), None)
        serial_uid = entry.serial_number if entry else None
        if not serial_uid:
            return {"error": f"{port}: USB serial number unavailable"}
        if expected and expected != serial_uid:
            return {"error": f"{port}: {serial_uid} != {expected}"}
    uid = serial_uid or expected
    probes = DebugProbeAggregator.get_all_connected_probes("cmsisdap:" + uid)
    return {"serial_uid": serial_uid, "boards": [
        {"unique_id": probe.unique_id, "info": probe.description} for probe in probes
        if not uid or probe.unique_id == uid]}


def compare_image(target, image):
    """Compare every nonempty physical load segment in the HC32F4A0xI's 2 MiB flash."""
    chip = target.read32(0x40010440)
    if chip != 0x484404A0:
        return {"matched": False, "reason": f"EFM CHIPID 0x{chip:08x}"}
    compared = 0
    for segment in image.iter_segments():
        if segment["p_type"] != "PT_LOAD" or not segment["p_filesz"]:
            continue
        start, size = segment["p_paddr"], segment["p_filesz"]
        if start + size > 0x200000:
            return {"matched": False, "reason": f"load segment outside flash at 0x{start:x}"}
        data = segment.data()
        for offset in range(0, size, 4096):
            address = start + offset
            expected = data[offset:offset + 4096]
            actual = bytes(target.read_memory_block8(address, len(expected)))
            if actual != expected:
                return {"matched": False, "reason": f"flash differs at 0x{address:x}..0x{address + len(expected) - 1:x}"}
            compared += len(expected)
    return {"matched": True, "bytes": compared} if compared else {"matched": False, "reason": "ELF has no loadable flash bytes"}


def check_connection(elf, uid, target, frequency, project, config):
    from elftools.elf.elffile import ELFFile
    from pyocd.core.session import Session
    from pyocd.probe.aggregator import DebugProbeAggregator

    options = dict(target_override=target, frequency=int(frequency), project_dir=project,
                   config_file=config, connect_mode="attach", auto_unlock=False, resume_on_disconnect=False)
    serial = uid.removeprefix("cmsisdap:")
    probes = DebugProbeAggregator.get_all_connected_probes(uid)
    exact = [probe for probe in probes if probe.unique_id == serial]
    if len(exact) != 1:
        return {"matched": False, "reason": "selected probe disconnected"}
    with open(elf, "rb") as stream, Session(exact[0], options=options) as session:
        return compare_image(session.target, ELFFile(stream))


if __name__ == "__main__":
    try:
        if sys.argv[1] == "--probes":
            print(json.dumps(probe_candidates(*sys.argv[2:])))
        else:
            if not sys.argv[2].startswith("cmsisdap:"):
                raise ValueError("expected a CMSIS-DAP probe id")
            print(json.dumps(check_connection(*sys.argv[1:])))
    except Exception as error:
        print(json.dumps({"matched": False, "reason": str(error), "error": str(error)}))
