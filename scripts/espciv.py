#!/usr/bin/env python3
"""Tiny Civilizations board tool (tasks.md 3.3): one command for any Wi-Fi ESP32.

Run through espciv.cmd at the repo root, which loads the ESP-IDF environment
(idf.py, esptool, pyserial) first.

  espciv list                        boards on USB, without touching them
  espciv flash                       find the board, detect its chip, build that
                                     target, flash it (the world and tape stay)
  espciv flash --fresh               erase first: a new world (use whenever the
                                     world rules change, tasks.md 1.10)
  espciv flash --port COM6           pick the board when several are plugged in
  espciv flash --dry-run             detect and show what would run, flash nothing

Each chip builds into its own firmware/build_<target>/ (with its own sdkconfig),
so switching between a C5 and a WROOM never needs a clean build. Per-chip
settings come from firmware/sdkconfig.defaults.<target> (tasks.md 3.2).
"""
import argparse
import re
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FIRMWARE = ROOT / "firmware"

# USB IDs of ESP32 boards: Espressif's built-in USB, and the bridge chips
# classic-ESP32 boards use (Silicon Labs CP210x, WCH CH340/CH343, FTDI).
USB_VENDORS = {
    0x303A: "ESP32 built-in USB",
    0x10C4: "CP210x USB bridge",
    0x1A86: "CH340 USB bridge",
    0x0403: "FTDI USB bridge",
}

# esptool's chip name -> ESP-IDF target. Chips without Wi-Fi (H2, P4) can't sail
# the sea lanes, so they're left out on purpose.
CHIP_TARGETS = {
    "ESP32": "esp32",
    "ESP32-S2": "esp32s2",
    "ESP32-S3": "esp32s3",
    "ESP32-C2": "esp32c2",
    "ESP32-C3": "esp32c3",
    "ESP32-C5": "esp32c5",
    "ESP32-C6": "esp32c6",
    "ESP32-C61": "esp32c61",
}


def find_boards():
    from serial.tools import list_ports
    boards = []
    for p in list_ports.comports():
        if p.vid in USB_VENDORS:
            boards.append((p.device, USB_VENDORS[p.vid], p.description or ""))
    return sorted(boards)


def cmd_list(_args):
    boards = find_boards()
    if not boards:
        print("No ESP32 boards on USB. (A board on a CP210x or CH340 bridge needs its Windows driver.)")
        return 1
    for port, kind, desc in boards:
        print(f"  {port:7} {kind:20} {desc}")
    return 0


def pick_port(args):
    if args.port:
        return args.port
    boards = find_boards()
    if len(boards) == 1:
        return boards[0][0]
    if not boards:
        sys.exit("No ESP32 board found on USB. Plug one in (or pass --port).")
    listing = "\n".join(f"  {p:7} {k}  {d}" for p, k, d in boards)
    sys.exit(f"Several boards are plugged in; pick one with --port:\n{listing}")


def detect_chip(port):
    """Ask the chip what it is (esptool; this briefly resets the board)."""
    out = subprocess.run([sys.executable, "-m", "esptool", "--port", port, "chip_id"],
                         capture_output=True, text=True)
    text = out.stdout + out.stderr
    m = re.search(r"Detecting chip type\.\.\.\s*(ESP32[-\w]*)", text) or re.search(r"Chip type:\s*(ESP32[-\w]*)", text)
    if not m:
        sys.exit(f"Couldn't detect the chip on {port}:\n{text.strip()[-600:]}")
    chip = m.group(1).upper()
    detail = re.search(r"Chip is (.+)", text)
    return chip, (detail.group(1).strip() if detail else chip)


def idf(args_list, dry_run):
    cmd = ["idf.py", *args_list]
    print("  $ " + " ".join(f'"{a}"' if " " in a else a for a in cmd))
    if dry_run:
        return 0
    return subprocess.run(cmd, cwd=FIRMWARE, shell=(sys.platform == "win32")).returncode


def check_board_talks(port, timeout=20.0):
    """After a flash: the board should answer with telemetry over its host link."""
    sys.path.insert(0, str(ROOT / "scripts" / "soak"))
    from hardware_burnin import (ACK_REQ_TELEMETRY, FRAME_ACK, FRAME_TELEMETRY, build_ack_payload,
                                 decode_wire_frame, encode_wire_frame, open_serial_with_retry,
                                 parse_telemetry)
    time.sleep(3.0)
    ser = open_serial_with_retry(port)
    try:
        buf = b""
        t0 = time.time()
        last_ask = 0.0
        while time.time() - t0 < timeout:
            if time.time() - last_ask > 2.0:
                ser.write(encode_wire_frame(FRAME_ACK, build_ack_payload(0, ACK_REQ_TELEMETRY)))
                last_ask = time.time()
            buf += ser.read(4096)
            while b"\x00" in buf:
                frame, buf = buf.split(b"\x00", 1)
                dec = decode_wire_frame(frame)
                if dec and dec[0] == FRAME_TELEMETRY:
                    return parse_telemetry(dec[1])
        return None
    finally:
        ser.close()


def cmd_flash(args):
    if args.base:
        sys.exit("The base station firmware isn't built yet (tasks.md 3.8). Only islands can be flashed for now.")
    port = pick_port(args)
    print(f"Board on {port}: detecting the chip...")
    chip, detail = detect_chip(port)
    target = CHIP_TARGETS.get(chip)
    if target is None:
        sys.exit(f"{detail}: not a Wi-Fi ESP32 this project supports ({', '.join(CHIP_TARGETS)}).")
    print(f"  {detail} -> target {target}")
    if not (FIRMWARE / f"sdkconfig.defaults.{target}").exists():
        print(f"  note: no sdkconfig.defaults.{target}; building with the shared defaults only.")

    build_dir = f"build_{target}"
    base = ["-B", build_dir, f"-DIDF_TARGET={target}", f"-DSDKCONFIG={build_dir}/sdkconfig", "-p", port]
    steps = ["erase-flash", "flash"] if args.fresh else ["flash"]
    print("Fresh world: erasing the board first." if args.fresh else "Keeping the board's world and tape.")
    rc = idf(base + steps, args.dry_run)
    if rc != 0:
        return rc
    if args.dry_run:
        print("Dry run: nothing was flashed.")
        return 0

    print("Checking that the board answers...")
    tel = check_board_talks(port)
    if tel is None:
        print("  No telemetry within 20 s. The flash itself succeeded; try `espciv list`, then a replug.")
        return 1
    print(f"  OK: tick {tel['tick']}, free heap {tel['free_heap']:,} B (min {tel['min_free_heap']:,}), "
          f"world {'recovered' if tel['flash_recovered'] else 'new'}")
    return 0


def main():
    ap = argparse.ArgumentParser(prog="espciv", description="Tiny Civilizations board tool")
    sub = ap.add_subparsers(dest="cmd")
    sub.add_parser("list", help="boards on USB (doesn't touch them)")
    fl = sub.add_parser("flash", help="detect the chip, build and flash the island firmware")
    fl.add_argument("--port", help="serial port (needed only when several boards are plugged in)")
    fl.add_argument("--fresh", action="store_true", help="erase first: a new world")
    fl.add_argument("--base", action="store_true", help="flash the base station (not built yet, task 2.8)")
    fl.add_argument("--dry-run", action="store_true", help="detect and show the commands, flash nothing")
    args = ap.parse_args()
    if args.cmd == "list":
        return cmd_list(args)
    if args.cmd == "flash":
        return cmd_flash(args)
    ap.print_help()
    return 0


if __name__ == "__main__":
    sys.exit(main())
