#!/usr/bin/env python3
"""
Tiny Civilizations — chronicle tape downloader (dock without a browser).

Sends one ACK with REQ_TAPE | REQ_SNAPSHOT | REQ_TELEMETRY (and SET_CLOCK
unless --no-clock), collects every TAPE_CHUNK frame until the EOF flag, plus
one WorldState snapshot and one telemetry frame, and writes them as hex to a
JSON file. scripts/soak/tape_report.mjs parses and replays the result.

Usage:
  python scripts/soak/tape_dump.py --port COM5 --out scripts/soak/tape_dump.json
"""

import argparse
import json
import struct
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from hardware_burnin import (  # noqa: E402
    FRAME_ACK,
    FRAME_TELEMETRY,
    FRAME_WORLD_STATE,
    crc32_world_state,
    decode_wire_frame,
    encode_wire_frame,
    open_serial_with_retry,
    parse_telemetry,
)

FRAME_TAPE_CHUNK = 0x06
ACK_REQ_SNAPSHOT = 0x01
ACK_REQ_TELEMETRY = 0x04
ACK_REQ_TAPE = 0x20
ACK_SET_CLOCK = 0x80


def build_ack(flags: int, epoch_sec: int) -> bytes:
    if flags & ACK_SET_CLOCK:
        return struct.pack("<IBBHI", 0, flags & 0xFF, 0, 0, epoch_sec & 0xFFFFFFFF)
    return struct.pack("<IBBH", 0, flags & 0xFF, 0, 0)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--port", default="COM5")
    ap.add_argument("--out", default="scripts/soak/tape_dump.json")
    ap.add_argument("--timeout-sec", type=float, default=120.0)
    ap.add_argument("--no-clock", action="store_true", help="don't send SET_CLOCK")
    args = ap.parse_args()

    ser = open_serial_with_retry(args.port)
    epoch = int(time.time())
    flags = ACK_REQ_TAPE | ACK_REQ_SNAPSHOT | ACK_REQ_TELEMETRY
    if not args.no_clock:
        flags |= ACK_SET_CLOCK
    ser.write(encode_wire_frame(FRAME_ACK, build_ack(flags, epoch)))
    ser.flush()

    chunks, world_hex, telemetry = [], None, None
    framing_errors, eof = 0, False
    next_seq, chunk_gaps = 0, 0
    rx = bytearray()
    deadline = time.time() + args.timeout_sec
    last_poll = time.time()
    try:
        while time.time() < deadline and not (eof and world_hex and telemetry):
            data = ser.read(4096)
            for b in data:
                if b != 0:
                    rx.append(b)
                    continue
                if not rx:
                    continue
                dec = decode_wire_frame(bytes(rx))
                rx.clear()
                if dec is None:
                    framing_errors += 1
                    continue
                ftype, payload = dec
                if ftype == FRAME_TAPE_CHUNK and len(payload) >= 8:
                    seq = struct.unpack_from("<I", payload, 0)[0]
                    if seq < next_seq:
                        continue  # a resend of a chunk we already have
                    if seq > next_seq:
                        chunk_gaps += seq - next_seq  # lost chunks: the tape is incomplete
                    next_seq = seq + 1
                    chunks.append(payload.hex())
                    if struct.unpack_from("<H", payload, 4)[0] & 0x01:
                        eof = True
                elif ftype == FRAME_WORLD_STATE and crc32_world_state(payload):
                    world_hex = payload.hex()
                elif ftype == FRAME_TELEMETRY:
                    telemetry = parse_telemetry(payload)
            if time.time() - last_poll > 3.0 and not (world_hex and telemetry):
                last_poll = time.time()
                ser.write(encode_wire_frame(
                    FRAME_ACK, build_ack(ACK_REQ_SNAPSHOT | ACK_REQ_TELEMETRY, 0)))
                ser.flush()
    finally:
        ser.close()

    out = {
        "pc_epoch_sec": epoch,
        "clock_sent": not args.no_clock,
        "tape_eof": eof,
        "framing_errors": framing_errors,
        "chunk_gaps": chunk_gaps,
        "telemetry": telemetry,
        "world_state_hex": world_hex,
        "tape_chunks_hex": chunks,
    }
    Path(args.out).write_text(json.dumps(out))
    print(f"chunks={len(chunks)} eof={eof} snapshot={'yes' if world_hex else 'no'} "
          f"framing_errors={framing_errors} chunk_gaps={chunk_gaps} -> {args.out}")
    if telemetry:
        print("telemetry:", json.dumps(telemetry))
    return 0 if eof and world_hex and not chunk_gaps else 1


if __name__ == "__main__":
    sys.exit(main())
