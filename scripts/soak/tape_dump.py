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


FRAME_BASE_INDEX = 0x07


def build_ack(flags: int, epoch_sec: int, board: int = 0) -> bytes:
    # board: which archived island a base station serves (schemas.md 4, BASE_INDEX); islands ignore it
    if flags & ACK_SET_CLOCK:
        return struct.pack("<IBBHI", 0, flags & 0xFF, board & 0xFF, 0, epoch_sec & 0xFFFFFFFF)
    return struct.pack("<IBBH", 0, flags & 0xFF, board & 0xFF, 0)


def parse_base_index(payload: bytes):
    """A base station's list of archived islands (schemas.md 4, frame 0x07)."""
    if not payload:
        return []
    n = payload[0]
    keys = ("board_id", "world_seed", "snapshot_tick", "snapshot_unix", "tape_bytes", "last_sync_unix")
    return [dict(zip(keys, struct.unpack_from("<6I", payload, 4 + 24 * i)))
            for i in range(n) if 4 + 24 * (i + 1) <= len(payload)]


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--port", default="COM5")
    ap.add_argument("--out", default="scripts/soak/tape_dump.json")
    ap.add_argument("--timeout-sec", type=float, default=120.0)
    ap.add_argument("--no-clock", action="store_true", help="don't send SET_CLOCK")
    ap.add_argument("--board", type=int, default=0, help="on a base station: which archived island")
    args = ap.parse_args()
    out = dump(args.port, args.out, board=args.board, timeout_sec=args.timeout_sec, send_clock=not args.no_clock)
    return 0 if out["tape_eof"] and out["world_state_hex"] and not out["chunk_gaps"] else 1


def dump(port, out_path, board=0, timeout_sec=120.0, send_clock=True, quiet=False):
    ser = open_serial_with_retry(port)
    epoch = int(time.time())
    flags = ACK_REQ_TAPE | ACK_REQ_SNAPSHOT | ACK_REQ_TELEMETRY
    if send_clock:
        flags |= ACK_SET_CLOCK
    ser.write(encode_wire_frame(FRAME_ACK, build_ack(flags, epoch, board)))
    ser.flush()

    chunks, world_hex, telemetry, base_index = [], None, None, None
    framing_errors, eof = 0, False
    next_seq, chunk_gaps = 0, 0
    rx = bytearray()
    deadline = time.time() + timeout_sec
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
                elif ftype == FRAME_BASE_INDEX:
                    base_index = parse_base_index(payload)
            if time.time() - last_poll > 3.0 and not (world_hex and telemetry):
                last_poll = time.time()
                ser.write(encode_wire_frame(
                    FRAME_ACK, build_ack(ACK_REQ_SNAPSHOT | ACK_REQ_TELEMETRY, 0, board)))
                ser.flush()
    finally:
        ser.close()

    entry = base_index[board] if base_index and board < len(base_index) else None
    out = {
        # From a base, "now" for the clock mapper is when the base got the island's snapshot.
        "pc_epoch_sec": entry["snapshot_unix"] if entry and entry["snapshot_unix"] else epoch,
        "source": "base" if base_index is not None else "board",
        "base_index": base_index,
        "board_index": board,
        "clock_sent": send_clock,
        "tape_eof": eof,
        "framing_errors": framing_errors,
        "chunk_gaps": chunk_gaps,
        "telemetry": telemetry,
        "world_state_hex": world_hex,
        "tape_chunks_hex": chunks,
    }
    if out_path:
        Path(out_path).write_text(json.dumps(out))
    if not quiet:
        print(f"chunks={len(chunks)} eof={eof} snapshot={'yes' if world_hex else 'no'} "
              f"framing_errors={framing_errors} chunk_gaps={chunk_gaps} -> {out_path}")
        if telemetry:
            print("telemetry:", json.dumps(telemetry))
        if base_index is not None:
            print("base index:", json.dumps(base_index))
    return out


if __name__ == "__main__":
    sys.exit(main())
