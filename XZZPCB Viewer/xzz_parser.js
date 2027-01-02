/* Reads an XZZPCB .pcb file into plain lists of objects. The byte layout is
 * documented in imhex-files/XZZPCB.hexpat.
 * Coordinates and sizes are in 1/10000 mil with y up, angles in 1/10000 degree. */

"use strict";

const XzzParser = (() => {
  const DesCipher = typeof Des !== "undefined" ? Des : require("./des.js");
  const KEY = DesCipher.schedule([0xdc, 0xfc, 0x12, 0xac, 0, 0, 0, 0]);
  const HEADER = 0x20;

  const utf8 = new TextDecoder("utf-8", { fatal: true });
  const gb = new TextDecoder("gb18030");
  const latin = new TextDecoder("latin1");

  // Text is GB2312 unless it is valid UTF-8.
  function decodeText(bytes) {
    let text;
    if (bytes.every((b) => b < 0x80)) text = latin.decode(bytes);
    else {
      try {
        text = utf8.decode(bytes);
      } catch {
        text = gb.decode(bytes);
      }
    }
    return text.replace(/^[\0\s]+|[\0\s]+$/g, "");
  }

  class Reader {
    constructor(bytes) {
      this.bytes = bytes;
      this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      this.pos = 0;
    }
    get left() {
      return this.bytes.length - this.pos;
    }
    u8() {
      return this.view.getUint8(this.pos++);
    }
    u32() {
      this.pos += 4;
      return this.view.getUint32(this.pos - 4, true);
    }
    i32() {
      this.pos += 4;
      return this.view.getInt32(this.pos - 4, true);
    }
    take(size) {
      if (size > this.left) throw new RangeError(`need ${size} bytes, ${this.left} left`);
      this.pos += size;
      return this.bytes.subarray(this.pos - size, this.pos);
    }
    text() {
      return decodeText(this.take(this.u32()));
    }
    optionalU32() {
      return this.left >= 4 ? this.u32() : 0;
    }
    // A few files store a garbage length here.
    optionalText() {
      if (this.left < 4) return "";
      const size = this.u32();
      return size <= this.left ? decodeText(this.take(size)) : "";
    }
  }

  const emptyBoard = () => ({
    segments: [],
    arcs: [],
    rects: [],
    vias: [],
    texts: [],
    pads: [],
    parts: [],
    images: [],
    nets: new Map(),
    warnings: [],
    skipped: 0,
  });

  const padOutline = (r) => ({ w: r.u32(), h: r.u32(), shape: r.u8() });

  // Inside a part every object points back to it through `part`.
  function readObject(kind, r, board, part) {
    switch (kind) {
      case 1: {
        const layer = r.u32();
        const arc = { layer, x: r.i32(), y: r.i32(), r: r.i32(), start: r.i32(), end: r.i32(), width: r.i32(), net: r.optionalU32(), part };
        board.arcs.push(arc);
        return;
      }
      case 2: {
        const via = { x: r.i32(), y: r.i32(), outer: r.i32(), inner: r.i32(), from: r.u32(), to: r.u32(), net: r.optionalU32(), text: r.optionalText(), part };
        board.vias.push(via);
        return;
      }
      case 3: {
        const layer = r.u32();
        const rect = { layer, x: r.i32(), y: r.i32(), x1: r.i32(), y1: r.i32(), x2: r.i32(), y2: r.i32(), rotation: r.i32(), net: r.optionalU32(), part };
        board.rects.push(rect);
        return;
      }
      case 5: {
        const layer = r.u32();
        const segment = { layer, x1: r.i32(), y1: r.i32(), x2: r.i32(), y2: r.i32(), width: r.i32(), net: r.optionalU32(), part };
        board.segments.push(segment);
        return;
      }
      case 6: {
        const layer = r.u32();
        const text = { layer, x: r.i32(), y: r.i32(), height: r.u32(), stroke: r.u32(), rotation: r.i32(), font: r.u8(), mirrored: r.u8() !== 0, text: r.text(), part };
        board.texts.push(text);
        if (part) part.texts.push(text);
        return;
      }
      case 9: {
        const layer = r.u32();
        const pad = { layer, x: r.i32(), y: r.i32(), holeX: r.u32(), rotation: r.i32(), name: r.text() };
        pad.top = padOutline(r);
        pad.inner = padOutline(r);
        pad.bottomOutline = padOutline(r);
        pad.holeY = r.u32();
        r.u8();
        pad.net = r.u32();
        pad.reading = r.optionalText();
        pad.part = part;
        board.pads.push(pad);
        if (part) part.pads.push(pad);
        return;
      }
      default:
        throw new Error(`unknown type ${kind}`);
    }
  }

  function readPart(block, board) {
    const outer = new Reader(block);
    const size = outer.u32();
    const r = new Reader(outer.take(Math.min(size, outer.left)));
    const layer = r.u32();
    const part = { layer, x: r.i32(), y: r.i32(), rotation: r.i32(), showName: r.u8() !== 0, showValue: r.u8() !== 0, pads: [], texts: [] };
    part.package = r.text();
    board.parts.push(part);
    readStream(r, board, part);
    namePart(part);
  }

  // Protel's stand-in for a value that was never filled in
  const NO_VALUE = /^(comment|none)$/i;

  // The name comes first, then the value.
  function namePart(part) {
    part.name = part.texts[0]?.text || "";
    const value = part.texts[1]?.text || "";
    part.value = NO_VALUE.test(value.trim()) ? "" : value;
  }

  function readStream(r, board, part) {
    while (r.left >= 5) {
      if (r.view.getUint32(r.pos, true) === 0) {
        r.pos += 4;
        continue;
      }
      const kind = r.u8();
      const size = r.u32();
      if (size > r.left) {
        board.skipped++;
        return;
      }
      const body = r.take(size);
      try {
        if (kind === 7 && !part) readPart(DesCipher.decrypt(KEY, body), board);
        else readObject(kind, new Reader(body), board, part);
      } catch {
        board.skipped++;
      }
    }
  }

  function readImages(bytes, board) {
    const r = new Reader(bytes);
    while (r.left >= 15) {
      r.pos += 3;
      board.images.push({ x: r.i32(), y: r.i32(), path: r.text() });
    }
  }

  function readNets(bytes, board) {
    const r = new Reader(bytes);
    while (r.left >= 8) {
      const size = r.u32();
      const index = r.u32();
      if (size < 8 || size - 8 > r.left) break;
      board.nets.set(index, decodeText(r.take(size - 8)));
    }
  }

  // The offsets in a board header count from the start of that header.
  function readBoard(data, base) {
    const board = emptyBoard();
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const offset = (n) => view.getUint32(base + n * 4, true) + base;
    const block = (start, what) => {
      if (start + 4 > data.length) {
        board.warnings.push(`This file is cut off: ${what} missing.`);
        return new Uint8Array(0);
      }
      const size = view.getUint32(start, true);
      if (start + 4 + size > data.length) board.warnings.push(`This file is cut off: some of ${what} missing.`);
      return data.subarray(start + 4, start + 4 + size);
    };
    readStream(new Reader(block(offset(0), "the board is")), board, null);
    try {
      readImages(block(offset(1), "the picture list is"), board);
    } catch {
      board.skipped++;
    }
    readNets(block(offset(2), "the net names are"), board);
    repair(board);
    if (board.skipped) board.warnings.push(`${board.skipped} damaged objects are left out.`);
    return board;
  }

  // --- Repair of coordinates that a board's origin or unit has spoiled --------
  // A board that comes this close to both ends of the number range has run over them.
  const EDGE = 20000000;
  const TOO_LARGE = 840000000; // About 2.1 m
  // Distance between the pins of a two-pin part when its board is stored 25.4 times too large.
  const WIDE_PITCH = 400 * 10000;
  const POINTS = [["x", "y"], ["x1", "y1"], ["x2", "y2"]];

  function eachCoordinate(board, axis, f) {
    for (const kind of ["segments", "arcs", "rects", "vias", "texts", "pads", "parts"])
      for (const item of board[kind])
        for (const names of POINTS) if (item[names[axis]] !== undefined) item[names[axis]] = f(item[names[axis]]);
  }

  // Moves the widest empty stretch to the ends of the number range when
  // coordinates have run over them.
  function unwrapAxis(board, axis) {
    let lo = Infinity;
    let hi = -Infinity;
    const values = [];
    eachCoordinate(board, axis, (v) => {
      lo = Math.min(lo, v);
      hi = Math.max(hi, v);
      values.push(v);
      return v;
    });
    if (lo > -0x80000000 + EDGE || hi < 0x7fffffff - EDGE) return hi - lo > TOO_LARGE ? "large" : "";
    values.sort((a, b) => a - b);
    let widest = 0;
    let cut = 0;
    for (let i = 1; i < values.length; i++)
      if (values[i] - values[i - 1] > widest) {
        widest = values[i] - values[i - 1];
        cut = Math.trunc((values[i] + values[i - 1]) / 2);
      }
    eachCoordinate(board, axis, (v) => ((v - cut + 0x100000000) % 0x100000000) - 0x80000000);
    return "wrapped";
  }

  function repair(board) {
    const state = [0, 1].map((axis) => unwrapAxis(board, axis));
    if (state.includes("wrapped"))
      board.warnings.push("Some positions in this file are damaged. Parts can be in the wrong place, and the two sides can overlap.");
    if (!state.includes("large")) return;
    const pitches = board.parts
      .filter((p) => p.pads.length === 2)
      .map(({ pads: [a, b] }) => Math.hypot(a.x - b.x, a.y - b.y))
      .sort((a, b) => a - b);
    if (!(pitches[pitches.length >> 1] > WIDE_PITCH)) return;
    for (const axis of [0, 1]) eachCoordinate(board, axis, (v) => Math.round(v / 25.4));
    for (const arc of board.arcs) arc.r = Math.round(arc.r / 25.4);
  }

  // The single-byte XOR covers everything up to the end of the net block.
  function deXor(raw) {
    const key = raw[0x10];
    const u32 = (at) => ((raw[at] ^ key) | ((raw[at + 1] ^ key) << 8) | ((raw[at + 2] ^ key) << 16) | ((raw[at + 3] ^ key) << 24)) >>> 0;
    const signature = String.fromCharCode(...raw.subarray(0, 6).map((b) => b ^ key));
    if (raw.length < 0x44 || signature !== "XZZPCB") throw new Error("This is not an XZZPCB file.");
    const nets = u32(0x28) + HEADER;
    const end = nets + 4 <= raw.length ? Math.min(nets + 4 + u32(nets), raw.length) : raw.length;
    const data = new Uint8Array(raw);
    if (key) for (let i = 0; i < end; i++) data[i] ^= key;
    return { data, end };
  }

  /* Returns { board, older, trailer }. `older` is the earlier revision that a
   * few files keep in front of the current board, and `trailer` holds the bytes
   * of the metadata sections. */
  function parse(buffer) {
    const { data, end } = deXor(new Uint8Array(buffer));
    const board = readBoard(data, HEADER);
    const mainStart = new DataView(data.buffer).getUint32(HEADER, true);
    let older = null;
    if (mainStart !== HEADER) {
      try {
        older = readBoard(data, 0x40);
        if (!older.parts.length && !older.segments.length) older = null;
      } catch {
        older = null;
      }
    }
    return { board, older, trailer: data.subarray(end) };
  }

  return { parse, emptyBoard, namePart, decodeText };
})();

if (typeof module !== "undefined" && module.exports) module.exports = XzzParser;
