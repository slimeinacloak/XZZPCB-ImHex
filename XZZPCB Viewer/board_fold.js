/* Finds boards drawn as two separate copies, one per side, and folds the bottom
 * copy back under the top one.
 *
 * Every candidate pairing is scored on independent evidence and accepted on the
 * total, so no single clue (a symmetric outline, a shared net) can fold a board
 * on its own. Distances are in mils, points are [x, y]. */

"use strict";

const BoardFold = (() => {
  const MIL = 10000;
  const LAYER = { top: 1, bottom: 16, outline: 28 };
  // Copies are redrawn by hand in some files and drift by a few mils.
  const THROUGH = 34;
  const TOLERANCE = 6;
  // Outline drift that still counts as the same shape, at half weight.
  const LOOSE = 25;
  const ACCEPT = 4;
  const MANY_EDGES = 50000;
  const LONG_OUTLINE = 1e7;
  // Single pads two copies share before they count as the facing sides of stacked boards.
  const CONTACTS = 40;
  const MAX_ISLANDS = 40;
  // Two drawings of the same hole.
  const SAME_SPOT = 8;

  const mil = (x, y) => [x / MIL, y / MIL];
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const mod = (v, n) => ((v % n) + n) % n;
  const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
  const push = (map, key, value) => {
    const found = map.get(key);
    if (found) found.push(value);
    else map.set(key, [value]);
  };

  // --- Geometry ------------------------------------------------------------
  function bboxOf(points) {
    let box = null;
    for (const p of points) {
      if (!box) box = { lo: [p[0], p[1]], hi: [p[0], p[1]] };
      for (const i of [0, 1]) {
        if (p[i] < box.lo[i]) box.lo[i] = p[i];
        if (p[i] > box.hi[i]) box.hi[i] = p[i];
      }
    }
    return box;
  }
  const center = (b) => [(b.lo[0] + b.hi[0]) / 2, (b.lo[1] + b.hi[1]) / 2];
  const sizeOf = (b) => [b.hi[0] - b.lo[0], b.hi[1] - b.lo[1]];
  const diagonal = (b) => dist(b.lo, b.hi);
  const boxDistance = (b, p) =>
    Math.hypot(Math.max(b.lo[0] - p[0], p[0] - b.hi[0], 0), Math.max(b.lo[1] - p[1], p[1] - b.hi[1], 0));
  const boxContains = (outer, inner) =>
    [0, 1].every((i) => inner.lo[i] >= outer.lo[i] - 1 && inner.hi[i] <= outer.hi[i] + 1);

  // Counter-clockwise, and a full turn when both ends meet.
  function sweep(arc) {
    const s = mod((arc.end - arc.start) / MIL, 360);
    return s < 1e-6 ? 360 : s;
  }
  function arcPoint(arc, t) {
    const angle = ((arc.start / MIL + sweep(arc) * t) * Math.PI) / 180;
    return [(arc.x + arc.r * Math.cos(angle)) / MIL, (arc.y + arc.r * Math.sin(angle)) / MIL];
  }

  // An axis-aligned mirror or half turn followed by a shift.
  const apply = (t, p) => [(t.flip[0] ? -p[0] : p[0]) + t.shift[0], (t.flip[1] ? -p[1] : p[1]) + t.shift[1]];
  const inverse = (t) => ({ flip: t.flip, shift: t.shift.map((s, i) => (t.flip[i] ? s : -s)) });
  const isMirror = (t) => t.flip[0] !== t.flip[1];

  function makeEdge(item) {
    const arc = item.r !== undefined;
    const a = arc ? arcPoint(item, 0) : mil(item.x1, item.y1);
    const b = arc ? arcPoint(item, 1) : mil(item.x2, item.y2);
    const length = arc ? ((item.r / MIL) * sweep(item) * Math.PI) / 180 : dist(a, b);
    const sample = (step) => {
      const n = clamp(Math.ceil(length / step), 1, 20000);
      const out = [];
      for (let i = 0; i <= n; i++) {
        const t = i / n;
        out.push(arc ? arcPoint(item, t) : [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      }
      return out;
    };
    return { item, ends: [a, b], length, sample, bbox: bboxOf(sample(50)) };
  }

  // --- Islands: outline edges that touch --------------------------------------
  const cellKey = (x, y) => x * 4194304 + y;

  function findIslands(edges) {
    const JOIN = 3;
    const parent = edges.map((_, i) => i);
    const root = (i) => {
      while (parent[i] !== i) i = parent[i] = parent[parent[i]];
      return i;
    };
    const cell = (p) => [Math.round(p[0] / JOIN), Math.round(p[1] / JOIN)];
    const ends = new Map();
    const near = (p) => {
      const [x, y] = cell(p);
      const out = [];
      for (let dx = -1; dx <= 1; dx++)
        for (let dy = -1; dy <= 1; dy++)
          for (const e of ends.get(cellKey(x + dx, y + dy)) || []) if (dist(p, e.p) <= JOIN) out.push(e);
      return out;
    };
    edges.forEach((edge, i) => {
      for (const p of edge.ends) {
        for (const other of near(p)) parent[root(i)] = root(other.i);
        push(ends, cellKey(...cell(p)), { i, p });
      }
    });
    const groups = new Map();
    edges.forEach((_, i) => push(groups, root(i), i));
    const islands = [...groups.values()].map((members) => {
      const polylines = members.map((i) => edges[i].sample(20));
      return {
        edges: members,
        polylines,
        bbox: bboxOf(polylines.flat()),
        closed: members.every((i) => edges[i].ends.every((p) => near(p).length > 1)),
      };
    });
    return islands.sort((a, b) => diagonal(b.bbox) - diagonal(a.bbox));
  }

  // Even-odd test. Corners that do not quite meet let the test fail at their
  // exact height, so the heights next to it vote too.
  function encloses(island, p) {
    let votes = 0;
    for (const shift of [0, 1.3, -1.7]) {
      const y = p[1] + shift;
      let inside = false;
      for (const line of island.polylines) {
        for (let i = 1; i < line.length; i++) {
          const a = line[i - 1];
          const b = line[i];
          if (a[1] > y !== b[1] > y && p[0] < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
        }
      }
      if (inside) votes++;
    }
    return votes >= 2;
  }

  // Inside several boxes but no outline, the tightest box is the likeliest owner.
  function nearestIsland(islands, p) {
    let best = [];
    let nearest = Infinity;
    islands.forEach((island, i) => {
      const d = boxDistance(island.bbox, p);
      if (d < nearest) best = [];
      if (d <= nearest) {
        nearest = d;
        best.push(i);
      }
    });
    if (best.length > 1) {
      const hit = best.find((i) => encloses(islands[i], p));
      if (hit !== undefined) return hit;
      best.sort((a, b) => diagonal(islands[a].bbox) - diagonal(islands[b].bbox));
    }
    return best[0];
  }

  function mergeNested(islands, absorb) {
    const out = [];
    islands.forEach((island, i) => {
      const outer = out.find((o) => boxContains(o.bbox, island.bbox));
      if (outer && absorb(i, island)) {
        outer.edges.push(...island.edges);
        outer.polylines.push(...island.polylines);
      } else out.push({ ...island, edges: [...island.edges], polylines: [...island.polylines] });
    });
    return out;
  }

  // --- What the comparison looks at -------------------------------------------
  function collect(board) {
    const out = { edges: [], vias: [], holes: [], pins: [], singles: [], parts: [], traces: [] };
    for (const list of [board.segments, board.arcs]) {
      for (const item of list) {
        if (item.part) continue;
        if (item.layer === LAYER.outline) out.edges.push(makeEdge(item));
        else if (item.layer <= LAYER.bottom && item.r === undefined)
          out.traces.push({ at: anchor(item), layer: item.layer });
      }
    }
    for (const v of board.vias) if (!v.part) out.vias.push({ at: mil(v.x, v.y), net: v.net, key: `${v.net},${v.from},${v.to}` });
    for (const p of board.pads) {
      const at = mil(p.x, p.y);
      const pin = { at, net: p.net, layer: p.layer, key: p.net };
      if (p.holeX > 0) out.holes.push({ at, key: `${p.net},${Math.floor(p.holeX / 1000)}` });
      else if (p.part && p.part.pads.length === 1) out.singles.push(pin);
      out.pins.push(pin);
    }
    for (const part of board.parts) {
      const bbox = bboxOf(part.pads.map((p) => mil(p.x, p.y)));
      if (bbox) out.parts.push({ at: center(bbox), bbox, mirrored: part.texts.some((t) => t.mirrored) });
    }
    return out;
  }

  const KINDS = ["vias", "holes", "pins", "singles", "parts", "traces"];

  function pick(objects, owns) {
    const scene = { edges: objects.edges.filter((e) => owns([(e.ends[0][0] + e.ends[1][0]) / 2, (e.ends[0][1] + e.ends[1][1]) / 2])), clip: null };
    for (const kind of KINDS) scene[kind] = objects[kind].filter((o) => owns(o.at));
    return scene;
  }

  // Splits the objects between all islands in one go.
  function pickPerIsland(objects, islands, count) {
    const scenes = Array.from({ length: count }, (_, i) => {
      const scene = { edges: islands[i].edges.map((e) => objects.edges[e]), clip: null };
      for (const kind of KINDS) scene[kind] = [];
      return scene;
    });
    for (const kind of KINDS) for (const o of objects[kind]) scenes[nearestIsland(islands, o.at)]?.[kind].push(o);
    return scenes;
  }

  const owns = (half, p) => p[half.axis] >= half.split === half.high;
  // Like `owns`, but an edge on the line belongs to both copies.
  const touches = (half, p) =>
    half.high ? p[half.axis] - half.split >= -TOLERANCE : p[half.axis] - half.split <= TOLERANCE;

  class PointGrid {
    constructor(points, reach) {
      this.reach = reach;
      this.cells = new Map();
      for (const p of points) push(this.cells, cellKey(Math.floor(p[0] / reach), Math.floor(p[1] / reach)), p);
    }
    nearest(p) {
      const x = Math.floor(p[0] / this.reach);
      const y = Math.floor(p[1] / this.reach);
      let best = null;
      let bestD = this.reach;
      for (let dx = -1; dx <= 1; dx++)
        for (let dy = -1; dy <= 1; dy++)
          for (const q of this.cells.get(cellKey(x + dx, y + dy)) || []) {
            const d = dist(p, q);
            if (d < bestD || (!best && d === bestD)) {
              bestD = d;
              best = q;
            }
          }
      return best;
    }
  }

  const byKey = (list) => {
    const map = new Map();
    for (const o of list) push(map, o.key, o.at);
    return map;
  };

  // A scene prepared for repeated comparison.
  function makeCopy(scene) {
    const inside = (p) => !scene.clip || touches(scene.clip, p);
    const sample = (step) => scene.edges.flatMap((e) => e.sample(step)).filter(inside);
    const samples = sample(15);
    const bbox = bboxOf(samples) || bboxOf(scene.pins.map((p) => p.at));
    if (!bbox) return null;
    return {
      bbox,
      samples,
      corners: scene.edges.flatMap((e) => e.ends).filter(inside),
      grid: new PointGrid(sample(4), TOLERANCE),
      loose: new PointGrid(samples, LOOSE),
      vias: byKey(scene.vias),
      holes: byKey(scene.holes),
      nets: byKey(scene.pins.filter((p) => p.net !== 0)),
    };
  }

  // --- Scoring ---------------------------------------------------------------
  // Counts points of `a` that land on a point of `b` with the same key. Only as
  // many as the scarcer copy holds can match, since each copy leaves out what
  // does not reach its side.
  function matchKeyed(a, b, t) {
    let hit = 0;
    let total = 0;
    const back = inverse(t);
    for (const [key, from] of a) {
      const to = b.get(key);
      if (!to) continue;
      const [few, many, move] = from.length <= to.length ? [from, to, t] : [to, from, back];
      total += few.length;
      if (many.length > 32) {
        const grid = new PointGrid(many, TOLERANCE);
        for (const p of few) if (grid.nearest(apply(move, p))) hit++;
      } else {
        for (const p of few) {
          const q = apply(move, p);
          if (many.some((m) => dist(q, m) <= TOLERANCE)) hit++;
        }
      }
    }
    return [hit, total];
  }

  function outlineMatch(a, b, t) {
    if (!a.samples.length || !b.samples.length) return null;
    const share = (from, to, move) => {
      let points = from.samples.map((p) => apply(move, p));
      let weight = 1;
      // Some files draw both copies inside a grid of cells and use one cell for
      // each. Only the cells that land on each other can be compared then.
      const covered = points.filter((p) => boxDistance(to.bbox, p) <= TOLERANCE);
      if (covered.length < 0.95 * points.length && covered.length > 0.4 * points.length) {
        points = covered;
        weight = 0.95;
      }
      let count = 0;
      for (const p of points) count += (to.grid.nearest(p) ? 1 : 0) + (to.loose.nearest(p) ? 1 : 0);
      return (weight * count) / (2 * points.length);
    };
    return Math.min(share(a, b, t), share(b, a, inverse(t)));
  }

  // The most common shift among point pairs.
  function vote(shifts, binSize) {
    const bins = new Map();
    for (const s of shifts) {
      const x = Math.round(s[0] / binSize);
      const y = Math.round(s[1] / binSize);
      const key = cellKey(x, y);
      let bin = bins.get(key);
      if (!bin) bins.set(key, (bin = { x, y, n: 0, sx: 0, sy: 0 }));
      bin.n++;
      bin.sx += s[0];
      bin.sy += s[1];
    }
    let best = null;
    for (const bin of [...bins.values()].sort((a, b) => b.n - a.n).slice(0, 50)) {
      const sum = { n: 0, sx: 0, sy: 0 };
      for (let dx = -1; dx <= 1; dx++)
        for (let dy = -1; dy <= 1; dy++) {
          const other = bins.get(cellKey(bin.x + dx, bin.y + dy));
          if (!other) continue;
          sum.n += other.n;
          sum.sx += other.sx;
          sum.sy += other.sy;
        }
      if (!best || sum.n > best.n) best = sum;
    }
    return best && [best.sx / best.n, best.sy / best.n];
  }

  const shiftBetween = (flip, from, to) => [to[0] - (flip[0] ? -from[0] : from[0]), to[1] - (flip[1] ? -from[1] : from[1])];

  function* keyedShifts(a, b, flip, maxPairs) {
    for (const [key, from] of a) {
      const to = b.get(key);
      if (!to || from.length * to.length > maxPairs) continue;
      for (const p of from) for (const q of to) yield shiftBetween(flip, p, q);
    }
  }

  function geometryScore(e) {
    const outline = e.outline === null ? 0 : clamp(((e.outline - 0.7) / 0.3) * 6, -6, 6);
    const points = ([hit, total], weight) =>
      total < 3 ? 0 : clamp((hit / total - 0.3) / 0.5, -0.6, 1) * weight * Math.min(total / 20, 1);
    return outline + points(e.vias, 10) + points(e.holes, 5);
  }

  // Components wired together through a net with few pins sit close to each
  // other on a real board, also when they are on opposite sides.
  function closeNets(a, b, t) {
    const near = Math.min(0.1 * diagonal(b.bbox), 300);
    let close = 0;
    for (const [net, from] of a.nets) {
      const to = b.nets.get(net);
      if (!to || from.length + to.length > 6) continue;
      if (
        from.some((p) => {
          const q = apply(t, p);
          return to.some((m) => dist(q, m) < near);
        })
      )
        close++;
    }
    return close;
  }

  // Removes the offset left by binning or uneven bounding boxes.
  function refine(a, b, t) {
    const off = [[], []];
    const add = (p, q) => {
      off[0].push(q[0] - p[0]);
      off[1].push(q[1] - p[1]);
    };
    for (const [key, from] of a.vias) {
      const to = b.vias.get(key);
      if (!to) continue;
      for (const raw of from.slice(0, 50)) {
        const p = apply(t, raw);
        let best = null;
        for (const q of to) if (dist(p, q) <= TOLERANCE && (!best || dist(p, q) < dist(p, best))) best = q;
        if (best) add(p, best);
      }
    }
    if (off[0].length < 5) {
      const corners = new PointGrid(b.corners, TOLERANCE);
      for (const raw of a.corners) {
        const p = apply(t, raw);
        const q = corners.nearest(p);
        if (q) add(p, q);
      }
    }
    const median = (v) => (v.length ? v.sort((x, y) => x - y)[v.length >> 1] : 0);
    return { flip: t.flip, shift: [t.shift[0] + median(off[0]), t.shift[1] + median(off[1])] };
  }

  // Evidence for one orientation, before orientations are compared.
  function measure(a, b, flip) {
    const thin = (points) => {
      const step = Math.floor(points.length / 300) + 1;
      return points.filter((_, i) => i % step === 0);
    };
    const ca = thin(a.corners);
    const cb = thin(b.corners);
    const cornerPairs = function* () {
      for (const p of ca) for (const q of cb) yield shiftBetween(flip, p, q);
    };
    // Linked parts sit near each other but not on top of each other, so nets
    // only give a rough shift. The bounding boxes then tell which edges meet.
    let netShift = vote(keyedShifts(a.nets, b.nets, flip, 9), 250);
    if (netShift) {
      const t = { flip, shift: netShift };
      const moved = bboxOf([apply(t, a.bbox.lo), apply(t, a.bbox.hi)]);
      netShift = netShift.map((rough, i) => {
        const levels = (box) => [box.lo[i], center(box)[i], box.hi[i]];
        const gaps = levels(moved).flatMap((from) => levels(b.bbox).map((to) => to - from));
        return rough + gaps.reduce((x, y) => (Math.abs(y) < Math.abs(x) ? y : x));
      });
    }
    const candidates = [
      shiftBetween(flip, center(a.bbox), center(b.bbox)),
      vote(keyedShifts(a.vias, b.vias, flip, 400), 4),
      vote(keyedShifts(a.holes, b.holes, flip, 400), 4),
      vote(cornerPairs(), 4),
      netShift,
    ];
    let best = null;
    for (const shift of candidates) {
      if (!shift) continue;
      const t = refine(a, b, { flip, shift });
      const e = {
        outline: outlineMatch(a, b, t),
        vias: matchKeyed(a.vias, b.vias, t),
        holes: matchKeyed(a.holes, b.holes, t),
        nets: closeNets(a, b, t),
      };
      const score = geometryScore(e) + Math.sqrt(e.nets);
      if (!best || score > best.score) best = { score, t, e };
    }
    return best;
  }

  // True when the copper layers of one copy all come before those of the other.
  function layersSeparate(a, b) {
    const range = (scene) => {
      const layers = scene.traces.map((t) => t.layer).sort((x, y) => x - y);
      // A few strays do not hide a clean split.
      const cut = Math.floor(layers.length / 50);
      return layers.length ? [layers[cut], layers[layers.length - 1 - cut]] : null;
    };
    const ra = range(a);
    const rb = range(b);
    return !!ra && !!rb && (ra[1] < rb[0] || rb[1] < ra[0]);
  }

  const mirroredShare = (s) => s.parts.filter((p) => p.mirrored).length / Math.max(s.parts.length, 1);

  // Whether the copies show the facing sides of two boards that are soldered
  // onto each other. Their outlines and nets match like those of one board, but
  // so do their contact pads.
  function facesMeet(a, b, t) {
    const few = Math.min(a.singles.length, b.singles.length);
    if (few < CONTACTS) return false;
    const [hit] = matchKeyed(byKey(b.singles), byKey(a.singles), t);
    return hit >= CONTACTS && 2 * hit >= few && 2 * hit < Math.min(a.pins.length, b.pins.length);
  }

  // The best orientation for a pair of copies, moving `b` onto `a`.
  function compare(a, b, straddling) {
    const copyA = makeCopy(a);
    const copyB = makeCopy(b);
    if (!copyA || !copyB) return null;
    const ca = center(copyA.bbox);
    const cb = center(copyB.bbox);
    const sideBySide = Math.abs(ca[0] - cb[0]) >= Math.abs(ca[1] - cb[1]);
    const measured = [
      [true, false],
      [false, true],
      [false, false],
      [true, true],
    ].map((flip) => measure(copyB, copyA, flip));
    const separate = (layersSeparate(a, b) ? 1 : 0) + (Math.abs(mirroredShare(a) - mirroredShare(b)) > 0.5 ? 1 : 0);
    let best = null;
    measured.forEach(({ t, e }, i) => {
      const other = Math.max(...measured.filter((_, j) => j !== i).map((m) => m.e.nets));
      let score = geometryScore(e) - 2 * straddling + 2 * separate;
      // Standard deviations between the two counts: a few nets by chance weigh nothing.
      score += clamp((e.nets - other) / Math.sqrt(e.nets + other + 1), -10, 12);
      const natural = t.flip[0] === sideBySide && t.flip[1] === !sideBySide;
      score += natural ? 1 : isMirror(t) ? -1 : -3;
      const sharesVias = e.vias[1] >= 20 && 2 * e.vias[0] > e.vias[1];
      if (!sharesVias && facesMeet(a, b, t)) score -= 100;
      if (!best || score > best.score) best = { score, t, outline: e.outline };
    });
    return best;
  }

  // Positive when `a` looks like the top side.
  function topScore(a, b) {
    const share = (n, total) => n / Math.max(total, 1);
    const traces = (s, layer) => s.traces.filter((t) => t.layer === layer).length;
    const lean = (layer) => {
      const na = traces(a, layer);
      const nb = traces(b, layer);
      return share(na, na + nb) - share(nb, na + nb);
    };
    const bottomPins = (s) => share(s.pins.filter((p) => p.layer === LAYER.bottom).length, s.pins.length);
    return (
      4 * lean(LAYER.top) -
      4 * lean(LAYER.bottom) +
      4 * (bottomPins(b) - bottomPins(a)) +
      2 * (mirroredShare(b) - mirroredShare(a))
    );
  }

  function makeFold(regions, found, a, b) {
    let aOnTop = topScore(a, b);
    if (Math.abs(aOnTop) < 0.3) {
      // Without other signs the top side is the left or the upper copy.
      const ca = center(makeCopy(a).bbox);
      const cb = center(makeCopy(b).bbox);
      const dx = cb[0] - ca[0];
      const dy = ca[1] - cb[1];
      aOnTop = Math.abs(dx) >= Math.abs(dy) ? dx : dy;
    }
    const [ra, rb] = regions;
    const common = { score: found.score, outline: found.outline };
    return aOnTop >= 0
      ? { top: ra, bottom: rb, toTop: found.t, ...common }
      : { top: rb, bottom: ra, toTop: inverse(found.t), ...common };
  }

  // Tries to cut a drawing, or one island of it, in two along the middle.
  function splitInHalf(whole, island, axis) {
    const copy = makeCopy(whole);
    if (!copy) return null;
    const { bbox } = copy;
    const split = center(bbox)[axis];
    const half = (high) => ({ axis, split, high });
    const scene = (high) => {
      const out = { edges: whole.edges, clip: half(high) };
      for (const kind of KINDS) out[kind] = whole[kind].filter((o) => owns(half(high), o.at));
      return out;
    };
    const a = scene(false);
    const b = scene(true);
    const straddling = whole.parts.filter((p) => p.bbox.lo[axis] < split - 20 && p.bbox.hi[axis] > split + 20).length;
    const crossing = whole.edges.some(({ bbox: e }) => e.lo[axis] < split - TOLERANCE && e.hi[axis] > split + TOLERANCE);
    const divided = whole.edges.some(
      ({ bbox: e }) =>
        e.lo[axis] > split - 50 && e.hi[axis] < split + 50 && sizeOf(e)[1 - axis] > 0.7 * sizeOf(bbox)[1 - axis],
    );
    const found = compare(a, b, straddling);
    if (!found) return null;
    // A single symmetric board also matches itself, but its edge runs through the middle.
    if (crossing && !divided) found.score -= 8;
    return makeFold([false, true].map((high) => ({ island, half: half(high) })), found, a, b);
  }

  function bestSplit(whole, island) {
    const [x, y] = [0, 1].map((axis) => splitInHalf(whole, island, axis));
    return !x || (y && y.score >= x.score) ? y : x;
  }

  function pairIslands(objects, islands) {
    const n = Math.min(islands.length, MAX_ISLANDS);
    const scenes = pickPerIsland(objects, islands, n);
    const found = [];
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const a = sizeOf(islands[i].bbox);
        const b = sizeOf(islands[j].bbox);
        if ([0, 1].some((k) => Math.abs(a[k] - b[k]) > 20 + 0.02 * a[k])) continue;
        if (!scenes[i].pins.length && !scenes[j].pins.length) continue;
        const best = compare(scenes[i], scenes[j], 0);
        if (best && best.score >= ACCEPT) found.push({ i, j, best });
      }
    }
    found.sort((x, y) => y.best.score - x.best.score);
    const used = new Set();
    const folds = [];
    for (const { i, j, best } of found) {
      if (used.has(i) || used.has(j)) continue;
      used.add(i).add(j);
      folds.push(makeFold([i, j].map((island) => ({ island, half: null })), best, scenes[i], scenes[j]));
    }
    for (let i = 0; i < n; i++) {
      // Copies that share an edge form a single island.
      if (used.has(i) || scenes[i].pins.length <= 20) continue;
      const fold = bestSplit(scenes[i], i);
      if (fold && fold.score >= ACCEPT) folds.push(fold);
    }
    return folds;
  }

  /* Returns { folds, islands }. Each fold names the region of the drawing that
   * holds the bottom side and the move that puts it onto the top side. */
  function plan(board) {
    const objects = collect(board);
    const length = objects.edges.reduce((sum, e) => sum + e.length, 0);
    if (objects.edges.length > MANY_EDGES || length > LONG_OUTLINE) return { folds: [], islands: [], edges: [] };
    const edges = objects.edges;
    let whole = bestSplit(
      pick(objects, () => true),
      null,
    );
    if (whole && whole.score < ACCEPT) whole = null;
    if (whole && (whole.outline === null || whole.outline > 0.985)) return { folds: [whole], islands: [], edges };
    // A cut-out is empty, while a small board drawn in a notch of a larger one has pins.
    let islands = mergeNested(
      findIslands(edges),
      (_, island) => !island.closed || !objects.pins.some((p) => boxDistance(island.bbox, p.at) < 3 && encloses(island, p.at)),
    );
    let folds = pairIslands(objects, islands);
    const nested = (i) => islands.slice(0, i).some((o) => boxContains(o.bbox, islands[i].bbox));
    const paired = (i) => folds.some((f) => f.top.island === i || f.bottom.island === i);
    const lone = new Set(islands.map((_, i) => i).filter((i) => nested(i) && !paired(i)));
    if (lone.size) {
      // A frame around some of the parts, not a board of its own.
      islands = mergeNested(islands, (i) => lone.has(i));
      folds = pairIslands(objects, islands);
    }
    return folds.length ? { folds, islands, edges } : { folds: whole ? [whole] : [], islands: [], edges };
  }

  // --- Applying a plan ---------------------------------------------------------
  // The point that decides which copy an object belongs to.
  function anchor(item) {
    if (item.r !== undefined) return arcPoint(item, 0.5);
    if (item.width !== undefined) return mil((item.x1 + item.x2) / 2, (item.y1 + item.y2) / 2);
    return mil(item.x, item.y);
  }
  function partAnchor(part) {
    const box = bboxOf(part.pads.map((p) => mil(p.x, p.y)));
    return box ? center(box) : mil(part.x, part.y);
  }

  const bottomLayer = (layer) => (layer === LAYER.top ? LAYER.bottom : [17, 19, 21].includes(layer) ? layer + 1 : layer);

  function movePoint(t, x, y) {
    const p = apply(t, mil(x, y));
    return [Math.round(p[0] * MIL), Math.round(p[1] * MIL)];
  }
  const FULL = 360 * MIL;
  // Direction of a ray after the move.
  const moveAngle = ({ flip }, a) =>
    mod(flip[0] ? (flip[1] ? a + FULL / 2 : FULL / 2 - a) : flip[1] ? -a : a, FULL);
  // Orientation of an object that is drawn mirrored once it has been flipped.
  const moveRotation = ({ flip }, r) =>
    mod(flip[0] ? (flip[1] ? r + FULL / 2 : -r) : flip[1] ? FULL / 2 - r : r, FULL);

  function moveItem(t, item) {
    const out = { ...item };
    if (item.x !== undefined) [out.x, out.y] = movePoint(t, item.x, item.y);
    if (item.x1 !== undefined) {
      [out.x1, out.y1] = movePoint(t, item.x1, item.y1);
      [out.x2, out.y2] = movePoint(t, item.x2, item.y2);
    }
    if (item.rotation !== undefined) out.rotation = moveRotation(t, item.rotation);
    if (item.start !== undefined) {
      const ends = [moveAngle(t, item.start), moveAngle(t, item.end)];
      [out.start, out.end] = isMirror(t) ? ends.reverse() : ends;
    }
    if (item.mirrored !== undefined) out.mirrored = item.mirrored !== isMirror(t);
    if (item.layer !== undefined) out.layer = bottomLayer(item.layer);
    // Marks a pad whose own outline is drawn mirrored.
    out.bottom = true;
    return out;
  }

  // Cuts an outline edge that runs across both copies at the line between them.
  function cutEdge(half, item) {
    if (item.r !== undefined) return touches(half, anchor(item)) ? item : null;
    const a = mil(item.x1, item.y1);
    const b = mil(item.x2, item.y2);
    const keepA = touches(half, a);
    const keepB = touches(half, b);
    if (keepA && keepB) return item;
    if (!keepA && !keepB) return null;
    const t = (half.split - a[half.axis]) / (b[half.axis] - a[half.axis]);
    // The line belongs to the other copy and only comes close to this one.
    if (!(t >= 0 && t <= 1)) return null;
    const x = Math.round((a[0] + (b[0] - a[0]) * t) * MIL);
    const y = Math.round((a[1] + (b[1] - a[1]) * t) * MIL);
    return keepB ? { ...item, x1: x, y1: y } : { ...item, x2: x, y2: y };
  }

  // Drops parts that only repeat the holes of a part on the other side. The
  // fuller drawing wins, and the top one when both are equal.
  function dropRepeatedParts(board) {
    const isHole = (p) => p.holeX > 0 || p.layer === LAYER.outline;
    const spots = new Map();
    const cell = (v) => Math.floor(v / MIL / SAME_SPOT);
    for (const part of board.parts)
      for (const p of part.pads) if (isHole(p)) push(spots, `${p.net},${cell(p.x)},${cell(p.y)}`, { part, p });
    const twinsOf = (p, bottom) => {
      const out = new Set();
      for (let dx = -1; dx <= 1; dx++)
        for (let dy = -1; dy <= 1; dy++)
          for (const s of spots.get(`${p.net},${cell(p.x) + dx},${cell(p.y) + dy}`) || [])
            if (s.part.bottom !== bottom && dist(mil(s.p.x, s.p.y), mil(p.x, p.y)) <= SAME_SPOT) out.add(s.part);
      return out;
    };
    const dropped = new Set();
    for (const part of board.parts) {
      if (!part.pads.length || !part.pads.every(isHole)) continue;
      let twins = null;
      for (const p of part.pads) {
        const here = twinsOf(p, part.bottom);
        twins = twins ? new Set([...twins].filter((t) => here.has(t))) : here;
        if (!twins.size) break;
      }
      const count = part.pads.length;
      const wins = (t) => t.pads.length > count || (t.pads.length === count && part.bottom && !t.bottom);
      if ([...twins].some((t) => !dropped.has(t) && wins(t))) dropped.add(part);
    }
    if (!dropped.size) return;
    board.parts = board.parts.filter((p) => !dropped.has(p));
    for (const kind of ["segments", "arcs", "rects", "texts", "pads"])
      board[kind] = board[kind].filter((item) => !dropped.has(item.part));
  }

  /* Returns a board with both sides in register, or null when the drawing is
   * not two copies. Objects of the bottom side carry `bottom`. */
  /* Files store most drilled pads on one copy only. Returns the missing ones as
   * { pad, drawn }, where `drawn` is the pad moved onto the other copy. */
  function missingHoles(board, { folds, islands }) {
    const holes = board.pads.filter((p) => p.holeX > 0 || p.layer === THROUGH);
    const drilled = new PointGrid(holes.map((p) => mil(p.x, p.y)), SAME_SPOT);
    const out = [];
    for (const pad of holes) {
      const at = mil(pad.x, pad.y);
      const island = islands.length ? nearestIsland(islands, at) : null;
      const inside = (region) => (region.island === null || region.island === island) && (!region.half || owns(region.half, at));
      const f = folds.find(({ top, bottom }) => inside(top) || inside(bottom));
      if (!f) continue;
      const fromTop = inside(f.top);
      const drawn = { ...moveItem(fromTop ? inverse(f.toTop) : f.toTop, pad), bottom: fromTop };
      if (!drilled.nearest(mil(drawn.x, drawn.y))) out.push({ pad, drawn });
    }
    return out;
  }

  function fold(board, planned = plan(board)) {
    const { folds, islands, edges } = planned;
    if (!folds.length) return null;
    const foldAt = (p) => {
      const island = islands.length ? nearestIsland(islands, p) : null;
      return folds.find(
        ({ bottom }) => (bottom.island === null || bottom.island === island) && (!bottom.half || owns(bottom.half, p)),
      );
    };
    const islandOf = new Map();
    islands.forEach((island, i) => island.edges.forEach((e) => islandOf.set(edges[e].item, i)));
    const keepEdge = (item) => {
      const island = islandOf.get(item) ?? null;
      for (const { top, bottom } of folds) {
        if (top.half) {
          if (top.island === null || top.island === island) return cutEdge(top.half, item);
        } else if (bottom.island === null || bottom.island === island) return null;
      }
      return item;
    };

    const out = { ...board, parts: [] };
    const newPart = new Map();
    const partFold = new Map();
    for (const part of board.parts) {
      const f = foldAt(partAnchor(part));
      const moved = { ...(f ? moveItem(f.toTop, part) : part), pads: [], texts: [] };
      moved.bottom = !!f || (part.pads.length > 0 && part.pads.every((p) => p.layer === LAYER.bottom));
      newPart.set(part, moved);
      partFold.set(part, f);
      out.parts.push(moved);
    }
    const move = (item) => {
      const f = item.part ? partFold.get(item.part) : foldAt(anchor(item));
      const moved = f ? moveItem(f.toTop, item) : { ...item };
      if (!f) moved.bottom = [16, 18, 20, 22].includes(item.layer);
      if (item.part) moved.part = newPart.get(item.part);
      return moved;
    };
    for (const kind of ["segments", "arcs"]) {
      out[kind] = [];
      for (const item of board[kind]) {
        if (item.layer === LAYER.outline && !item.part) {
          const kept = keepEdge(item);
          if (kept) out[kind].push({ ...kept });
        } else out[kind].push(move(item));
      }
    }
    for (const kind of ["rects", "texts", "pads"]) out[kind] = board[kind].map(move);
    for (const kind of ["texts", "pads"]) for (const item of out[kind]) item.part?.[kind].push(item);

    const spots = new Map();
    // Whether the same hole is already there, drawn on the other copy.
    const repeats = (key, item, bottom) => {
      const p = mil(item.x, item.y);
      const x = Math.floor(p[0] / SAME_SPOT);
      const y = Math.floor(p[1] / SAME_SPOT);
      for (let dx = -1; dx <= 1; dx++)
        for (let dy = -1; dy <= 1; dy++)
          for (const s of spots.get(`${key},${x + dx},${y + dy}`) || [])
            if (!s.taken && s.bottom !== bottom && dist(s.p, p) <= SAME_SPOT) {
              s.taken = true;
              return true;
            }
      push(spots, `${key},${x},${y}`, { p, bottom, taken: false });
      return false;
    };
    dropRepeatedParts(out);
    out.vias = board.vias.map(move).filter((v) => !repeats(`v${v.net},${v.from},${v.to}`, v, v.bottom));
    out.pads = out.pads.filter((p) => p.part || !p.holeX || !repeats(`h${p.net}`, p, p.bottom));
    return out;
  }

  return { fold, plan, missingHoles, findIslands, encloses, makeEdge, bboxOf, sweep };
})();

if (typeof module !== "undefined" && module.exports) module.exports = BoardFold;
