#!/usr/bin/env python3
"""
Tiny Civilizations — Hardware Burn-In & Power-Loss / Flash Recovery Harness (T4.5)

Connects to ESP32 over USB-Serial-JTAG using COBS + CRC-16-CCITT framing,
acknowledges HistEvent batches (0x04 ACK), validates WorldState CRC32, logs
heap/stack/ESP-NOW telemetry (0x05) to JSONL, and optionally executes a real
hardware reset via esptool to verify 256 KB circular flash checkpoint recovery.
"""

import argparse
import json
import os
import struct
import subprocess
import sys
import time
from pathlib import Path

try:
    import serial
except ImportError:
    print("pyserial not found in current Python environment.", file=sys.stderr)
    sys.exit(2)


WORLD_STATE_SIZE = 3648
HIST_EVENT_SIZE = 16

FRAME_WORLD_STATE = 0x01
FRAME_HIST_EVENT_BATCH = 0x02
FRAME_ANNALS_DUMP = 0x03
FRAME_ACK = 0x04
FRAME_TELEMETRY = 0x05

ACK_REQ_SNAPSHOT = 0x01
ACK_REQ_ANNALS = 0x02
ACK_REQ_TELEMETRY = 0x04
ACK_REQ_CHECKPOINT = 0x08
ACK_SET_TICK_MS = 0x10


def crc32_ieee(data: bytes) -> int:
    import zlib
    return zlib.crc32(data) & 0xFFFFFFFF


def crc32_world_state(buf: bytes) -> bool:
    if len(buf) != WORLD_STATE_SIZE:
        return False
    stored = struct.unpack_from("<I", buf, 40)[0]
    zeroed = buf[:40] + b"\x00\x00\x00\x00" + buf[44:]
    return crc32_ieee(zeroed) == stored


def crc16_ccitt(data: bytes) -> int:
    crc = 0xFFFF
    for b in data:
        crc ^= b << 8
        for _ in range(8):
            if crc & 0x8000:
                crc = ((crc << 1) ^ 0x1021) & 0xFFFF
            else:
                crc = (crc << 1) & 0xFFFF
    return crc


def cobs_encode(src: bytes) -> bytes:
    out = bytearray([0])
    code_idx = 0
    code = 1
    for b in src:
        if b == 0:
            out[code_idx] = code
            code_idx = len(out)
            out.append(0)
            code = 1
        else:
            out.append(b)
            code += 1
            if code == 0xFF:
                out[code_idx] = code
                code_idx = len(out)
                out.append(0)
                code = 1
    out[code_idx] = code
    return bytes(out)


def cobs_decode(src: bytes):
    if not src:
        return b""
    out = bytearray()
    idx = 0
    n = len(src)
    while idx < n:
        code = src[idx]
        idx += 1
        if code == 0:
            return None
        copy_len = code - 1
        if idx + copy_len > n:
            return None
        for _ in range(copy_len):
            b = src[idx]
            idx += 1
            if b == 0:
                return None
            out.append(b)
        if code < 0xFF and idx < n:
            out.append(0)
    return bytes(out)


def encode_wire_frame(frame_type: int, payload: bytes = b"") -> bytes:
    raw = bytearray(3 + len(payload) + 2)
    raw[0] = frame_type & 0xFF
    struct.pack_into("<H", raw, 1, len(payload))
    raw[3 : 3 + len(payload)] = payload
    crc = crc16_ccitt(raw[: 3 + len(payload)])
    struct.pack_into("<H", raw, 3 + len(payload), crc)
    return cobs_encode(bytes(raw)) + b"\x00"


def decode_wire_frame(enc_no_zero: bytes):
    raw = cobs_decode(enc_no_zero)
    if raw is None or len(raw) < 5:
        return None
    ftype = raw[0]
    plen = struct.unpack_from("<H", raw, 1)[0]
    if len(raw) != 3 + plen + 2:
        return None
    rx_crc = struct.unpack_from("<H", raw, 3 + plen)[0]
    calc_crc = crc16_ccitt(raw[: 3 + plen])
    if rx_crc != calc_crc:
        return None
    return ftype, raw[3 : 3 + plen]


def build_ack_payload(ack_count: int = 0, flags: int = 0, tick_ms_override: int = 0) -> bytes:
    return struct.pack("<IBBH", ack_count & 0xFFFFFFFF, flags & 0xFF, 0, tick_ms_override & 0xFFFF)


def parse_telemetry(payload: bytes):
    if len(payload) < 40:
        return None
    vals = struct.unpack_from("<IIIIIIIIIbbH", payload, 0)
    return {
        "tick": vals[0],
        "min_free_heap": vals[1],
        "free_heap": vals[2],
        "sim_stack_hwm": vals[3],
        "io_stack_hwm": vals[4],
        "espnow_tx_ok": vals[5],
        "espnow_tx_drops": vals[6],
        "espnow_rx_ok": vals[7],
        "flash_checkpoint_seq": vals[8],
        "reset_reason": vals[9] & 0xFF,
        "flash_recovered": (vals[10] & 0xFF) != 0,
        "espnow_recoveries": vals[11],
    }


# 460800 matches HOST_LINK_UART_BAUD (usb_serial_transport.hpp): classic ESP32 boards talk
# through a USB-UART bridge at that rate; USB-Serial-JTAG boards ignore it.
def open_serial_with_retry(port: str, baud: int = 460800, timeout_sec: float = 15.0):
    deadline = time.time() + timeout_sec
    last_err = None
    while time.time() < deadline:
        try:
            # Hold DTR/RTS low across open and close: on the C5's USB-Serial-JTAG
            # the default line toggling resets the chip (reset_reason 11).
            ser = serial.Serial()
            ser.port, ser.baudrate, ser.timeout, ser.write_timeout = port, baud, 0.1, 1.0
            ser.dtr = False
            ser.rts = False
            ser.open()
            time.sleep(0.15)
            ser.reset_input_buffer()
            return ser
        except Exception as exc:
            last_err = exc
            time.sleep(0.35)
    raise RuntimeError(f"Failed to open {port} within {timeout_sec}s: {last_err}")


def run_session(port: str, duration_sec: float, tick_ms: int, log_fp, stop_at_checkpoint: bool = False):
    ser = open_serial_with_retry(port)
    rx_buf = bytearray()
    stats = {
        "snapshots_ok": 0,
        "snapshots_bad_crc": 0,
        "events_received": 0,
        "annals_dumps": 0,
        "telemetry_count": 0,
        "framing_errors": 0,
        "world_seed": None,
        "board_id": None,
        "latest_tick": 0,
        "latest_telemetry": None,
        "min_heap_observed": None,
    }

    try:
        flags = ACK_REQ_SNAPSHOT | ACK_REQ_ANNALS | ACK_REQ_TELEMETRY
        if tick_ms > 0:
            flags |= ACK_SET_TICK_MS
        ser.write(encode_wire_frame(FRAME_ACK, build_ack_payload(0, flags, tick_ms)))
        ser.flush()

        start = time.time()
        last_poll = start
        checkpoint_requested = False

        while True:
            now = time.time()
            if now - start >= duration_sec:
                break

            chunk = ser.read(2048)
            if chunk:
                for b in chunk:
                    if b == 0:
                        if rx_buf:
                            decoded = decode_wire_frame(bytes(rx_buf))
                            rx_buf.clear()
                            if decoded is None:
                                stats["framing_errors"] += 1
                                continue
                            ftype, payload = decoded
                            if ftype == FRAME_WORLD_STATE:
                                if crc32_world_state(payload):
                                    stats["snapshots_ok"] += 1
                                    seed, tick, board_id = struct.unpack_from("<III", payload, 0)
                                    stats["world_seed"] = seed
                                    stats["board_id"] = board_id
                                    stats["latest_tick"] = tick
                                else:
                                    stats["snapshots_bad_crc"] += 1
                            elif ftype == FRAME_HIST_EVENT_BATCH:
                                if len(payload) > 0 and len(payload) % HIST_EVENT_SIZE == 0:
                                    cnt = len(payload) // HIST_EVENT_SIZE
                                    stats["events_received"] += cnt
                                    ser.write(encode_wire_frame(FRAME_ACK, build_ack_payload(cnt, 0, 0)))
                                    ser.flush()
                            elif ftype == FRAME_ANNALS_DUMP:
                                stats["annals_dumps"] += 1
                            elif ftype == FRAME_TELEMETRY:
                                tel = parse_telemetry(payload)
                                if tel:
                                    stats["telemetry_count"] += 1
                                    stats["latest_telemetry"] = tel
                                    stats["latest_tick"] = max(stats["latest_tick"], tel["tick"])
                                    mh = tel["min_free_heap"]
                                    if stats["min_heap_observed"] is None or mh < stats["min_heap_observed"]:
                                        stats["min_heap_observed"] = mh
                                    if log_fp:
                                        log_fp.write(json.dumps({"ts": now, **tel}) + "\n")
                                        log_fp.flush()
                    else:
                        if len(rx_buf) < 4300:
                            rx_buf.append(b)
                        else:
                            rx_buf.clear()
                            stats["framing_errors"] += 1

            # Periodically request snapshot + telemetry
            if now - last_poll >= 2.0:
                last_poll = now
                poll_flags = ACK_REQ_SNAPSHOT | ACK_REQ_TELEMETRY
                if (
                    stop_at_checkpoint
                    and not checkpoint_requested
                    and stats["latest_tick"] >= 10
                ):
                    poll_flags |= ACK_REQ_CHECKPOINT
                    checkpoint_requested = True
                ser.write(encode_wire_frame(FRAME_ACK, build_ack_payload(0, poll_flags, 0)))
                ser.flush()

            if (
                stop_at_checkpoint
                and stats["snapshots_ok"] >= 1
                and stats["latest_telemetry"] is not None
                and stats["latest_telemetry"]["flash_checkpoint_seq"] >= 1
                and stats["latest_tick"] >= 120
            ):
                break
    finally:
        ser.close()

    return stats


def hardware_reset_esptool(port: str):
    cmd = [sys.executable, "-m", "esptool", "--port", port, "--no-stub", "run"]
    res = subprocess.run(cmd, capture_output=True, text=True)
    if res.returncode != 0:
        # Fallback to DTR/RTS pulse via pyserial
        ser = serial.Serial(port, baudrate=115200, timeout=0.1)
        ser.dtr = False
        ser.rts = True
        time.sleep(0.1)
        ser.rts = False
        ser.close()


def main():
    parser = argparse.ArgumentParser(description="Tiny Civilizations hardware burn-in & flash recovery harness")
    parser.add_argument("--port", default="COM5", help="Serial port (default COM5)")
    parser.add_argument("--duration-sec", type=float, default=86400.0, help="Burn-in duration in seconds")
    parser.add_argument("--tick-ms", type=int, default=0, help="Optional tick interval override in ms (0=keep firmware default)")
    parser.add_argument("--verify-recovery", action="store_true", help="Trigger/wait for flash checkpoint, reset MCU, and verify recovery")
    parser.add_argument("--log", default="scripts/soak/burnin_telemetry.log", help="Telemetry JSONL output path")
    args = parser.parse_args()

    log_path = Path(args.log)
    log_path.parent.mkdir(parents=True, exist_ok=True)

    with open(log_path, "w", encoding="utf-8") as log_fp:
        if args.verify_recovery:
            print(f"[burnin] Phase 1: Running pre-reset soak on {args.port} (waiting for flash checkpoint >= tick 120)...")
            pre = run_session(args.port, max(args.duration_sec, 25.0), args.tick_ms or 100, log_fp, stop_at_checkpoint=True)
            print(f"[burnin] Pre-reset stats: {json.dumps(pre)}")
            if pre["snapshots_ok"] < 1 or pre["snapshots_bad_crc"] > 0:
                raise SystemExit("Pre-reset snapshot CRC32 check failed")
            pre_tel = pre["latest_telemetry"]
            if not pre_tel or pre_tel["flash_checkpoint_seq"] < 1:
                raise SystemExit("Pre-reset flash checkpoint did not trigger")

            print(f"[burnin] Triggering real hardware reset on {args.port}...")
            hardware_reset_esptool(args.port)
            time.sleep(1.5)

            print(f"[burnin] Phase 2: Reconnecting to {args.port} to verify circular flash recovery...")
            post = run_session(args.port, 8.0, 0, log_fp, stop_at_checkpoint=False)
            print(f"[burnin] Post-reset stats: {json.dumps(post)}")

            if post["snapshots_ok"] < 1 or post["snapshots_bad_crc"] > 0:
                raise SystemExit("Post-reset snapshot CRC32 check failed")
            if post["world_seed"] != pre["world_seed"]:
                raise SystemExit(
                    f"World seed mismatch after reset: pre={pre['world_seed']} post={post['world_seed']}"
                )
            post_tel = post["latest_telemetry"]
            if not post_tel or not post_tel["flash_recovered"]:
                raise SystemExit(f"Expected flash_recovered=True after reset, got {post_tel}")
            if post["latest_tick"] < 120:
                raise SystemExit(f"Expected tick >= 120 after checkpoint recovery, got {post['latest_tick']}")

            print(
                f"[burnin] PASS: Flash recovery verified! seed=0x{post['world_seed']:08X}, "
                f"checkpoint_seq={post_tel['flash_checkpoint_seq']}, tick={post['latest_tick']}, "
                f"min_free_heap={post_tel['min_free_heap']} B, "
                f"stack_hwm={post_tel['sim_stack_hwm']}/{post_tel['io_stack_hwm']} B"
            )
        else:
            print(f"[burnin] Running {args.duration_sec}s hardware soak on {args.port}...")
            res = run_session(args.port, args.duration_sec, args.tick_ms, log_fp, stop_at_checkpoint=False)
            print(f"[burnin] Summary: {json.dumps(res)}")
            if res["snapshots_ok"] < 1 or res["snapshots_bad_crc"] > 0:
                raise SystemExit("Burn-in failed snapshot validation")


if __name__ == "__main__":
    main()
