/* Turns a parsed board into what the renderer draws and the interface asks for:
 * shape instances grouped by layer, the board body, a net and part index, and a
 * grid for finding what lies under the pointer.
 * Scene coordinates are mils around the middle of the board, with y up. */

"use strict";

const BoardScene = (() => {
  const Fold = typeof BoardFold !== "undefined" ? BoardFold : require("./board_fold.js");
  const Components = typeof BoardComponents !== "undefined" ? BoardComponents : require("./board_components.js");
  const Meta = typeof XzzMetadata !== "undefined" ? XzzMetadata : require("./xzz_metadata.js");
  const MIL = 10000;
  const BOTTOM = 16;
  const OUTLINE = 28;
  const OPENING = 30;

  // 13 values of 4 bytes: x, y, half width, half height, cos, sin, corner radius,
  // hole half width, hole half height, net, part and shape, color A, color B.
  const STRIDE = 13;
  const SHAPE = { box: 0, octagon: 1, via: 2, component: 3 };
  const MEASURED = 4; // Flag next to the shape

  const COPPER = [
    "#c83434", "#7fc87f", "#ce7d2c", "#4fcbcb", "#db628b", "#a7a5c6", "#28ccd9", "#e8b2a7",
    "#f2eda1", "#2fa36b", "#9c6ade", "#5bc3eb", "#d4b85a", "#c95fc0", "#b5bd3c", "#4d7fc4",
  ];
  const OTHER_LAYERS = {
    17: ["Top silkscreen", "#e6e2c4"],
    18: ["Bottom silkscreen", "#b9a6e0"],
    19: ["Top paste", "#a8b0b8"],
    20: ["Bottom paste", "#7f8a94"],
    21: ["Top solder mask", "#a04fb0"],
    22: ["Bottom solder mask", "#2f9e8f"],
    23: ["Internal plane 1", "#7a8f4a"],
    24: ["Internal plane 2", "#8f6f4a"],
    25: ["Internal plane 3", "#4a6f8f"],
    26: ["Internal plane 4", "#8f4a6f"],
    27: ["Drill guide", "#c0603a"],
    28: ["Board outline", "#e8e8dc"],
    29: ["Mechanical 1", "#b4b44e"],
    30: ["Openings", "#f0c674"],
    31: ["Mechanical 3", "#6fa8a8"],
    32: ["Mechanical 4", "#a86fa8"],
    33: ["Drill drawing", "#d08040"],
    34: ["All layers", "#c9b26b"],
  };
  const PART_OUTLINE = { 17: "#e07a3f", 18: "#b57edc" };
  const PAD = { signal: "#d3a54a", ground: "#7b8794", open: "#4d5866", hole: "#8d99a6" };

  const layerName = (l) =>
    l === 1 ? "Top copper" : l === BOTTOM ? "Bottom copper" : l > 1 && l < BOTTOM ? `Inner copper ${l}` : OTHER_LAYERS[l]?.[0] || `Layer ${l}`;
  const layerShortName = (l) => (l === 1 ? "Top" : l === BOTTOM ? "Bottom" : String(l));
  const layerColor = (l) => (l >= 1 && l <= BOTTOM ? COPPER[l - 1] : OTHER_LAYERS[l]?.[1] || "#999999");

  // Little-endian RGBA
  const packed = new Map();
  function pack(hex) {
    let v = packed.get(hex);
    if (v === undefined) {
      const n = parseInt(hex.slice(1), 16);
      v = (((n & 255) << 16) | (n & 0xff00) | (n >> 16) | 0xff000000) >>> 0;
      packed.set(hex, v);
    }
    return v;
  }

  const isOpenNet = (name) => /^\(?(n\/?c|no_?connect|unconnected)\)?$/i.test(name);
  const isGroundNet = (name) => /(^|[^A-Z])[APDS]?GND(\d|[^A-Z]|$)|^VSS\d*$/i.test(name);

  class Group {
    constructor(key) {
      this.key = key;
      this.values = [];
      this.count = 0;
    }
    add(x, y, hx, hy, cos, sin, radius, holeX, holeY, net, tag, colorA, colorB) {
      this.values.push(x, y, hx, hy, cos, sin, radius, holeX, holeY, net, tag, colorA, colorB);
      this.count++;
    }
  }

  // --- Board body ----------------------------------------------------------------
  /* Closed rings of the outline and the openings as triangles for an even-odd
   * stencil fill. Shapes that do not close are left out, since they would
   * spill over the whole board. */
  function buildBody(board, toScene, isOpening) {
    const JOIN = 3;
    const MAX_GAP = 15;
    const rings = (layer) => {
      const seen = new Set();
      const lines = [];
      for (const item of [...board.segments, ...board.arcs]) {
        if (item.layer !== layer || item.part) continue;
        const line = Fold.makeEdge(item).sample(item.r === undefined ? Infinity : Math.max(item.r / MIL / 25, 1));
        if (line.length === 2 && Math.hypot(line[0][0] - line[1][0], line[0][1] - line[1][1]) < 0.01) continue;
        // Lines drawn twice would cancel each other.
        const mid = line[line.length >> 1];
        const key = [line[0], line[line.length - 1]].map((p) => p.map((v) => Math.round(v / 2)).join()).sort().join("|") + (line.length > 2 ? mid.map((v) => Math.round(v / 2)).join() : "");
        if (seen.has(key)) continue;
        seen.add(key);
        lines.push(line);
      }
      // Ends within reach of each other become one corner.
      const corners = [];
      const cells = new Map();
      const cornerAt = (p) => {
        const x = Math.round(p[0] / JOIN);
        const y = Math.round(p[1] / JOIN);
        let best = -1;
        let bestD = JOIN;
        for (let dx = -1; dx <= 1; dx++)
          for (let dy = -1; dy <= 1; dy++)
            for (const c of cells.get(`${x + dx},${y + dy}`) || []) {
              const d = Math.hypot(corners[c].p[0] - p[0], corners[c].p[1] - p[1]);
              if (d <= bestD) {
                bestD = d;
                best = c;
              }
            }
        if (best >= 0) return best;
        const key = `${x},${y}`;
        if (!cells.has(key)) cells.set(key, []);
        cells.get(key).push(corners.length);
        corners.push({ p, lines: new Set() });
        return corners.length - 1;
      };
      const edges = lines.map((line, i) => {
        const a = cornerAt(line[0]);
        const b = cornerAt(line[line.length - 1]);
        return { a, b, line: [corners[a].p, ...line.slice(1, -1), corners[b].p], i };
      });
      const link = (e, i) => {
        if (e.a === e.b) return;
        corners[e.a].lines.add(i);
        corners[e.b].lines.add(i);
      };
      edges.forEach(link);
      const loose = corners.map((_, i) => i).filter((i) => corners[i].lines.size === 1);
      if (loose.length < 400) {
        const gaps = [];
        loose.forEach((a, n) => {
          for (const b of loose.slice(n + 1)) {
            const d = Math.hypot(corners[a].p[0] - corners[b].p[0], corners[a].p[1] - corners[b].p[1]);
            if (d <= MAX_GAP) gaps.push([d, a, b]);
          }
        });
        for (const [, a, b] of gaps.sort((x, y) => x[0] - y[0])) {
          if (corners[a].lines.size !== 1 || corners[b].lines.size !== 1) continue;
          edges.push({ a, b, line: [corners[a].p, corners[b].p] });
          link(edges[edges.length - 1], edges.length - 1);
        }
      }
      // Lines that lead nowhere do not enclose anything.
      const alive = edges.map(() => true);
      const queue = corners.map((_, i) => i).filter((i) => corners[i].lines.size === 1);
      while (queue.length) {
        const c = corners[queue.pop()];
        for (const i of c.lines) {
          alive[i] = false;
          for (const end of [edges[i].a, edges[i].b]) {
            corners[end].lines.delete(i);
            if (corners[end].lines.size === 1) queue.push(end);
          }
        }
      }
      // The way around a group of shapes that share edges, such as two copies
      // with one common side: always the rightmost turn, from the leftmost corner.
      const around = (members) => {
        const ends = new Set(members.flatMap((i) => [edges[i].a, edges[i].b]));
        const first = [...ends].reduce((m, c) => (corners[c].p[0] < corners[m].p[0] ? c : m));
        const walk = [];
        let at = first;
        let back = Math.PI;
        for (let n = 0; n <= members.length * 2; n++) {
          let next = null;
          for (const i of corners[at].lines) {
            const line = edges[i].a === at ? edges[i].line : [...edges[i].line].reverse();
            const angle = Math.atan2(line[1][1] - line[0][1], line[1][0] - line[0][0]);
            const turn = (angle - back + 4 * Math.PI - 1e-9) % (2 * Math.PI);
            if (!next || turn < next.turn) next = { turn, line, to: edges[i].a === at ? edges[i].b : edges[i].a };
          }
          walk.push(next.line);
          at = next.to;
          const [p, q] = next.line.slice(-2);
          back = Math.atan2(p[1] - q[1], p[0] - q[0]);
          if (at === first) return walk;
        }
        return null;
      };
      // Connected rings. A corner with an odd number of lines means shapes that
      // share an edge, which even-odd filling cannot tell apart.
      const seenEdge = edges.map((_, i) => !alive[i]);
      const out = [];
      for (let i = 0; i < edges.length; i++) {
        if (seenEdge[i]) continue;
        const ring = { polylines: [], clean: true };
        const members = [];
        const stack = [i];
        seenEdge[i] = true;
        while (stack.length) {
          members.push(stack.pop());
          const e = edges[members[members.length - 1]];
          ring.polylines.push(e.line);
          for (const end of [e.a, e.b]) {
            if (corners[end].lines.size % 2) ring.clean = false;
            for (const j of corners[end].lines)
              if (!seenEdge[j]) {
                seenEdge[j] = true;
                stack.push(j);
              }
          }
        }
        if (!ring.clean) ring.polylines = around(members) || [];
        if (!ring.polylines.length) continue;
        ring.bbox = Fold.bboxOf(ring.polylines.flat());
        out.push(ring);
      }
      return out;
    };

    const outline = rings(OUTLINE);
    const openings = outline.length ? rings(OPENING).filter(isOpening) : [];
    const triangles = [];
    for (const { polylines } of [...outline, ...openings]) {
      const pivot = toScene(polylines[0][0]);
      for (const line of polylines)
        for (let i = 1; i < line.length; i++) triangles.push(...pivot, ...toScene(line[i - 1]), ...toScene(line[i]));
    }
    return new Float32Array(triangles);
  }

  // --- Picking ---------------------------------------------------------------------
  class Grid {
    constructor(bounds) {
      this.x = bounds.lo[0];
      this.y = bounds.lo[1];
      this.cell = Math.max(bounds.hi[0] - this.x, bounds.hi[1] - this.y, 1) / 220;
      this.cols = Math.ceil((bounds.hi[0] - this.x) / this.cell) + 1;
      this.rows = Math.ceil((bounds.hi[1] - this.y) / this.cell) + 1;
      this.cells = new Map();
    }
    range(x0, y0, x1, y1) {
      const clampTo = (v, n) => Math.min(Math.max(Math.floor(v), 0), n - 1);
      return [
        clampTo((x0 - this.x) / this.cell, this.cols),
        clampTo((y0 - this.y) / this.cell, this.rows),
        clampTo((x1 - this.x) / this.cell, this.cols),
        clampTo((y1 - this.y) / this.cell, this.rows),
      ];
    }
    add(o) {
      const ex = Math.abs(o.hx * o.cos) + Math.abs(o.hy * o.sin);
      const ey = Math.abs(o.hx * o.sin) + Math.abs(o.hy * o.cos);
      const [x0, y0, x1, y1] = this.range(o.x - ex, o.y - ey, o.x + ex, o.y + ey);
      const reach = this.cell * 0.75;
      for (let y = y0; y <= y1; y++)
        for (let x = x0; x <= x1; x++) {
          if (x1 - x0 > 1 && y1 - y0 > 1) {
            const cx = this.x + (x + 0.5) * this.cell;
            const cy = this.y + (y + 0.5) * this.cell;
            if (distance(o, cx, cy) > reach) continue;
          }
          const key = y * this.cols + x;
          const list = this.cells.get(key);
          if (list) list.push(o);
          else this.cells.set(key, [o]);
        }
    }
    *query(x0, y0, x1, y1) {
      const seen = new Set();
      const [c0, r0, c1, r1] = this.range(x0, y0, x1, y1);
      for (let r = r0; r <= r1; r++)
        for (let c = c0; c <= c1; c++)
          for (const o of this.cells.get(r * this.cols + c) || [])
            if (!seen.has(o)) {
              seen.add(o);
              yield o;
            }
    }
  }

  // Signed distance from a point to an object's box with rounded corners.
  function distance(o, x, y) {
    const dx = x - o.x;
    const dy = y - o.y;
    const qx = Math.abs(dx * o.cos + dy * o.sin) - o.hx + o.radius;
    const qy = Math.abs(dy * o.cos - dx * o.sin) - o.hy + o.radius;
    return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - o.radius;
  }

  // --- Nets and measurements -----------------------------------------------------------
  function buildNets(board, meta) {
    const nets = new Map();
    const netOf = (index) => {
      let net = nets.get(index);
      if (!net) {
        const name = board.nets.get(index) ?? (index ? `#${index}` : "");
        net = {
          index, name, pads: [], vias: 0, traces: 0,
          open: index === 0 || isOpenNet(name),
          ground: isGroundNet(name),
          alias: meta.netAlias.get(name) || "",
          note: meta.netNote.get(name) || "",
          voltage: meta.netVoltage.get(name) || "",
          reading: meta.netReading.get(name) || "",
          readingShared: false,
        };
        nets.set(index, net);
      }
      return net;
    };
    for (const index of board.nets.keys()) netOf(index);
    for (const pad of board.pads) {
      const net = netOf(pad.net);
      net.pads.push(pad);
      pad.info = {
        reading: (pad.part && meta.pinReading.get(Meta.pinKey(pad.part.name, pad.name))) || pad.reading,
        alias: (pad.part && meta.pinAlias.get(Meta.pinKey(pad.part.name, pad.name))) || "",
        fromNet: false,
      };
    }
    for (const v of board.vias) netOf(v.net).vias++;
    for (const kind of ["segments", "arcs", "rects"])
      for (const t of board[kind]) if (t.layer <= BOTTOM) netOf(t.net).traces++;
    for (const net of nets.values()) {
      // Ground touches everything, so one odd reading there says nothing about the rest.
      if (net.open || net.ground) continue;
      if (!net.reading) {
        // One value that all measured pads agree on holds for the whole net.
        const values = new Set(net.pads.map((p) => p.info.reading).filter(Boolean));
        if (values.size === 1) [net.reading] = values;
      }
      for (const { info } of net.pads) {
        if (info.reading || !net.reading) continue;
        info.reading = net.reading;
        info.fromNet = true;
      }
    }
    return nets;
  }

  // --- Scene ------------------------------------------------------------------------
  // A pad without a size on its own side takes the largest of its outlines.
  function padOutline(pad) {
    const own = pad.bottom || pad.layer === BOTTOM ? pad.bottomOutline : pad.top;
    if (own.w && own.h) return own;
    return [pad.top, pad.inner, pad.bottomOutline].reduce((a, b) => (b.w * b.h > a.w * a.h ? b : a));
  }

  // Frames and sockets with other parts inside would hide them.
  function surrounds(part, body, grid) {
    const r = Math.hypot(body.hx, body.hy);
    const inside = new Set();
    for (const o of grid.query(body.x - r, body.y - r, body.x + r, body.y + r)) {
      if (o.kind !== "part" || o.ref === part || o.ref.bottomSide !== part.bottomSide || o.ref.pads.length < 2) continue;
      if (distance({ ...body, kind: "pad" }, o.x, o.y) < 0) inside.add(o.ref);
    }
    return inside.size > 1;
  }

  // `missing` holds drilled pads to repeat on the other copy, from BoardFold.missingHoles.
  function build(board, meta, missing = []) {
    const nets = buildNets(board, meta);
    const netOf = (item) => nets.get(item.net);

    // Bounds follow the copper, pads and outline. Stray texts must not shrink the view.
    const points = function* () {
      for (const s of board.segments) {
        yield [s.x1 / MIL, s.y1 / MIL];
        yield [s.x2 / MIL, s.y2 / MIL];
      }
      for (const list of [board.pads, board.vias]) for (const p of list) yield [p.x / MIL, p.y / MIL];
      for (const a of board.arcs) yield* Fold.makeEdge(a).sample(a.r / MIL / 2 || 1);
      for (const r of board.rects) {
        yield [r.x1 / MIL, r.y1 / MIL];
        yield [r.x2 / MIL, r.y2 / MIL];
      }
    };
    const raw = Fold.bboxOf(points()) || { lo: [0, 0], hi: [1000, 1000] };
    const ox = (raw.lo[0] + raw.hi[0]) / 2;
    const oy = (raw.lo[1] + raw.hi[1]) / 2;
    const toScene = (p) => [p[0] - ox, p[1] - oy];
    const sx = (v) => v / MIL - ox;
    const sy = (v) => v / MIL - oy;
    const bounds = { lo: toScene(raw.lo), hi: toScene(raw.hi) };

    const grid = new Grid(bounds);
    const groups = new Map();
    const groupOf = (key) => {
      let g = groups.get(key);
      if (!g) groups.set(key, (g = new Group(key)));
      return g;
    };
    board.parts.forEach((part, i) => (part.id = i + 1));
    const tag = (part, shape) => (((part ? part.id : 0) << 3) | shape) >>> 0;

    const copperUsed = new Set();
    // Graphics inside a part are its outline, unless they are copper or a mask.
    const groupKey = (item) => (item.part && (item.layer === 17 || item.layer === 18) ? `P${item.layer}` : `L${item.layer}`);
    const colorOf = (item) => pack(groupKey(item)[0] === "P" ? PART_OUTLINE[item.layer] : layerColor(item.layer));

    const addLine = (key, x1, y1, x2, y2, half, item, color) => {
      const length = Math.hypot(x2 - x1, y2 - y1);
      const cos = length ? (x2 - x1) / length : 1;
      const sin = length ? (y2 - y1) / length : 0;
      const x = (x1 + x2) / 2;
      const y = (y1 + y2) / 2;
      const hx = length / 2 + half;
      groupOf(key).add(x, y, hx, half, cos, sin, half, 0, 0, item.net, tag(item.part, SHAPE.box), color, color);
      if (item.layer <= BOTTOM) grid.add({ kind: "trace", ref: item, group: key, x, y, hx, hy: half, cos, sin, radius: half });
    };

    for (const s of board.segments) {
      if (s.layer <= BOTTOM) copperUsed.add(s.layer);
      addLine(groupKey(s), sx(s.x1), sy(s.y1), sx(s.x2), sy(s.y2), s.width / MIL / 2, s, colorOf(s));
    }
    for (const a of board.arcs) {
      if (a.layer <= BOTTOM) copperUsed.add(a.layer);
      const r = Math.abs(a.r) / MIL;
      // Steps small enough to stay within 0.02 mil of the curve.
      const step = 2 * Math.acos(Math.max(1 - 0.02 / Math.max(r, 0.02), 0));
      const sweep = (Fold.sweep(a) * Math.PI) / 180;
      const n = Math.min(Math.max(Math.ceil(sweep / step), 2), 720);
      const from = ((a.start / MIL) * Math.PI) / 180;
      const at = (i) => [sx(a.x) + r * Math.cos(from + (sweep * i) / n), sy(a.y) + r * Math.sin(from + (sweep * i) / n)];
      let p = at(0);
      for (let i = 1; i <= n; i++) {
        const q = at(i);
        addLine(groupKey(a), p[0], p[1], q[0], q[1], a.width / MIL / 2, a, colorOf(a));
        p = q;
      }
    }
    for (const r of board.rects) {
      if (r.layer <= BOTTOM) copperUsed.add(r.layer);
      const angle = ((r.rotation / MIL) * Math.PI) / 180;
      const hx = Math.abs(r.x2 - r.x1) / MIL / 2;
      const hy = Math.abs(r.y2 - r.y1) / MIL / 2;
      const o = { kind: "trace", ref: r, group: groupKey(r), x: sx((r.x1 + r.x2) / 2), y: sy((r.y1 + r.y2) / 2), hx, hy, cos: Math.cos(angle), sin: Math.sin(angle), radius: 0 };
      groupOf(o.group).add(o.x, o.y, hx, hy, o.cos, o.sin, 0, 0, 0, r.net, tag(r.part, SHAPE.box), colorOf(r), colorOf(r));
      if (r.layer <= BOTTOM) grid.add(o);
    }

    const vias = [];
    for (const v of board.vias) {
      const [from, to] = [Math.min(v.from, v.to), Math.max(v.from, v.to)];
      const outer = v.outer / MIL / 2;
      const inner = Math.min(v.inner / MIL / 2, outer * 0.85);
      const o = { kind: "via", ref: v, group: `V${from}-${to}`, x: sx(v.x), y: sy(v.y), hx: outer, hy: outer, cos: 1, sin: 0, radius: outer, hole: inner, from, to };
      const through = from === 1 && to === BOTTOM;
      const color = (l) => pack(through ? "#9aa4ae" : layerColor(l));
      groupOf(o.group).add(o.x, o.y, outer, outer, 1, 0, outer, inner, inner, v.net, tag(v.part, SHAPE.via), color(from), color(to));
      vias.push(o);
      grid.add(o);
    }

    const partBoxes = new Map();
    const grow = (part, x, y, ex, ey) => {
      const box = partBoxes.get(part);
      if (!box) partBoxes.set(part, { lo: [x - ex, y - ey], hi: [x + ex, y + ey] });
      else {
        box.lo = [Math.min(box.lo[0], x - ex), Math.min(box.lo[1], y - ey)];
        box.hi = [Math.max(box.hi[0], x + ex), Math.max(box.hi[1], y + ey)];
      }
    };

    const twins = [];
    for (const { pad, drawn } of [...board.pads.map((p) => ({ pad: p, drawn: null })), ...missing]) {
      const net = netOf(pad);
      const through = pad.layer === 34 || pad.holeX > 0;
      const bottom = pad.bottom === true || pad.layer === BOTTOM;
      const group = through ? "pads:through" : bottom ? "pads:bottom" : pad.layer === 1 ? "pads:top" : `pads:${pad.layer}`;
      const placed = drawn || pad;
      const outline = padOutline(placed);
      const angle = ((placed.rotation / MIL) * Math.PI) / 180;
      const holeX = pad.holeX / MIL / 2;
      const holeY = (pad.holeY || pad.holeX) / MIL / 2;
      const hx = Math.max(outline.w / MIL / 2, holeX, 1);
      const hy = Math.max(outline.h / MIL / 2, holeY, 1);
      const min = Math.min(hx, hy);
      const shape = outline.shape === 3 ? SHAPE.octagon : SHAPE.box;
      const radius = outline.shape === 1 || outline.shape === 0 ? min : 0;
      // A hole as large as its pad has no copper around it.
      const bare = holeX > 0 && holeX >= hx * 0.98;
      const other = pad.layer > BOTTOM && pad.layer !== 34;
      const color = pack(bare ? PAD.hole : other ? layerColor(pad.layer) : net.open ? PAD.open : net.ground ? PAD.ground : PAD.signal);
      const o = { kind: "pad", ref: pad, group, x: sx(placed.x), y: sy(placed.y), hx, hy, cos: Math.cos(angle), sin: Math.sin(angle), radius };
      const measured = pad.info.reading || net.voltage || net.note || net.alias ? MEASURED : 0;
      const ring = bare ? 0.9 : 1;
      groupOf(group).add(o.x, o.y, hx, hy, o.cos, o.sin, radius, holeX * ring, holeY * ring, pad.net, tag(pad.part, shape | measured), color, color);
      grid.add(o);
      if (drawn) {
        twins.push(o);
        continue;
      }
      pad.shape = o;
      if (pad.part) grow(pad.part, o.x, o.y, Math.abs(hx * o.cos) + Math.abs(hy * o.sin), Math.abs(hx * o.sin) + Math.abs(hy * o.cos));
    }
    for (const s of board.segments) {
      if (!s.part || groupKey(s)[0] !== "P") continue;
      grow(s.part, sx(s.x1), sy(s.y1), 0, 0);
      grow(s.part, sx(s.x2), sy(s.y2), 0, 0);
    }

    // A via inside a pad shares its spot with the label of the pad.
    for (const via of vias) {
      for (const o of grid.query(via.x, via.y, via.x, via.y))
        if (o.kind === "pad" && distance(o, via.x, via.y) < 0) (via.pads ??= []).push(o.ref);
    }

    const byName = new Map();
    for (const part of board.parts) {
      const box = partBoxes.get(part);
      const info = meta.parts.get(part.name);
      part.info = { value: info?.value || part.value, alias: info?.alias || "", size: info?.size || "" };
      if (!byName.has(part.name)) byName.set(part.name, []);
      byName.get(part.name).push(part);
      part.bottomSide = part.bottom === true || part.layer === BOTTOM;
      if (!box) continue;
      part.box = { x: (box.lo[0] + box.hi[0]) / 2, y: (box.lo[1] + box.hi[1]) / 2, hx: (box.hi[0] - box.lo[0]) / 2, hy: (box.hi[1] - box.lo[1]) / 2 };
      grid.add({ kind: "part", ref: part, group: part.bottomSide ? "parts:bottom" : "parts:top", ...part.box, cos: 1, sin: 0, radius: 0 });
    }

    for (const part of board.parts) {
      if (!part.box) continue;
      const shapes = Components.shapesOf(part, nets);
      const body = shapes.find((s) => s.main) || shapes[0];
      if (!body || (part.pads.length > 2 && surrounds(part, body, grid))) continue;
      part.body = body;
      const group = groupOf(part.bottomSide ? "C:bottom" : "C:top");
      for (const s of shapes) group.add(s.x, s.y, s.hx, s.hy, s.cos, s.sin, s.radius, s.cap, s.pad, 0, tag(part, SHAPE.component), pack(s.color), pack(s.metal));
    }

    const texts = board.texts
      .filter((t) => t.text && t.height > 0)
      .map((t) => ({
        ref: t, text: t.text, x: sx(t.x), y: sy(t.y), height: t.height / MIL, mirrored: t.mirrored,
        bold: t.stroke / t.height > 0.14, angle: ((t.rotation / MIL) * Math.PI) / 180,
        group: groupKey(t), color: groupKey(t)[0] === "P" ? PART_OUTLINE[t.layer] : layerColor(t.layer),
      }));

    const pads = board.pads;
    const isOpening = (ring) =>
      !pads.some((p) => {
        const at = [p.x / MIL, p.y / MIL];
        return at[0] > ring.bbox.lo[0] && at[0] < ring.bbox.hi[0] && at[1] > ring.bbox.lo[1] && at[1] < ring.bbox.hi[1] && Fold.encloses(ring, at);
      });
    const body = buildBody(board, toScene, isOpening);

    // All groups share one buffer.
    let total = 0;
    for (const g of groups.values()) total += g.count;
    const floats = new Float32Array(total * STRIDE);
    const words = new Uint32Array(floats.buffer);
    let at = 0;
    for (const g of groups.values()) {
      g.first = at / STRIDE;
      const v = g.values;
      for (let i = 0; i < v.length; i += STRIDE) {
        for (let k = 0; k < 9; k++) floats[at + k] = v[i + k];
        for (let k = 9; k < STRIDE; k++) words[at + k] = v[i + k];
        at += STRIDE;
      }
      g.values = null;
    }

    return {
      board, meta, nets, groups, grid, vias, twins, texts, body, bounds, byName,
      instances: floats, origin: [ox, oy],
      copper: [...copperUsed].sort((a, b) => a - b),
      measured: pads.some((p) => p.info.reading) || [...nets.values()].some((n) => n.voltage || n.note || n.alias),
    };
  }

  return { build, distance, layerName, layerShortName, layerColor, PART_OUTLINE, PAD, STRIDE, BOTTOM };
})();

if (typeof module !== "undefined" && module.exports) module.exports = BoardScene;
