/* Works out what the component on a footprint looks like from above. Files hold
 * no bodies, so size and place come from the pads and the kind from the name. */

"use strict";

const BoardComponents = (() => {
  const METAL = "#cfd1d4";
  const BODY = {
    capacitor: "#ab8b72", resistor: "#26282c", inductor: "#4a4d53", diode: "#2e3035", small: "#3a3d42",
    chip: "#3f4146", lidded: "#b9bbbf", crystal: "#c3c2ba", can: "#a7abb1",
  };
  const MARKING = "#8e9197";
  const LIDDED_PINS = 900;
  const NO_BODY = /^(A?F?TP|MTP|PP|T|SH|SHLD|SHIELD|MH|H|HOLE|FM|FD|FID|MARK|BS|BD|ST|XW|JP|PJP|PJ|SP|GAP|SHORT|JNC|PAD|ANT|CLP|NO_REFDES)[\d_+]|SHIELD|TESTPOINT|FIDUCIAL|^MARK|^TP\d/i;
  const KINDS = [
    [/^(P?C|EC|CE|CA|CC|CV|TC|PEC)\d/i, "capacitor"],
    [/^(P?R|RT|PRT|RE|RS|VR|RV)\d/i, "resistor"],
    [/^(P?L|FB|FL|BL|PFB|IND)\d/i, "inductor"],
    [/^(P?D|ZD|PZD|LED|TVS|ED|DZ)\d/i, "diode"],
  ];
  const PACKAGES = [
    [/^CAP\b|^CAP[-_]/i, "capacitor"],
    [/^RES\b|^RES[-_]/i, "resistor"],
    [/^IND\b|^IND[-_]/i, "inductor"],
  ];
  const VALUES = [
    [/^[\d.]+\s?[pnuµ]F\b/i, "capacitor"],
    [/^[\d.]+\s?[nuµ]H\b/i, "inductor"],
  ];

  function kindOf(part, nets) {
    for (const [list, text] of [[KINDS, part.name], [PACKAGES, part.package], [VALUES, part.info.value]])
      for (const [pattern, kind] of list) if (pattern.test(text || "")) return kind;
    // Of the parts with two pins, one of them on ground, four in five are capacitors.
    const grounded = part.pads.filter((p) => nets.get(p.net)?.ground).length;
    return grounded === 1 ? "capacitor" : "small";
  }

  // Half the size of a pad along a direction.
  const reach = (o, x, y) => {
    const along = Math.abs(x * o.cos + y * o.sin);
    const across = Math.abs(y * o.cos - x * o.sin);
    return o.radius > 0 && o.hx === o.hy ? o.hx : along * o.hx + across * o.hy;
  };

  function twoPins(part, nets) {
    const [a, b] = part.pads.map((p) => p.shape);
    const gap = Math.hypot(b.x - a.x, b.y - a.y);
    if (gap < 1) return [];
    const cos = (b.x - a.x) / gap;
    const sin = (b.y - a.y) / gap;
    const along = Math.min(reach(a, cos, sin), reach(b, cos, sin));
    const across = Math.min(reach(a, -sin, cos), reach(b, -sin, cos));
    const space = gap - reach(a, cos, sin) - reach(b, cos, sin);
    const kind = kindOf(part, nets);
    const x = (a.x + b.x) / 2;
    const y = (a.y + b.y) / 2;
    if (part.pads.some((p) => p.holeX > 0)) {
      // A can on two wires, as wide as its outline
      if (kind !== "capacitor" || !part.box) return [];
      const { hx, hy } = part.box;
      const r = Math.min(hx, hy) * 0.96;
      if (Math.max(hx, hy) > r * 1.35) return [];
      return [{ x: part.box.x, y: part.box.y, hx: r, hy: r, cos: 1, sin: 0, radius: r, color: BODY.can, metal: BODY.can, cap: 0, pad: along }];
    }
    // Pads that nearly touch, or lie far apart, carry no chip component.
    if (space < along * 0.15 || space > Math.max(along, across) * 9) return [];
    const hx = gap / 2 + along * 0.45;
    const hy = Math.min(across * 0.88, hx * 1.6);
    const cap = Math.min(hx * 0.5, hx - space / 2);
    const out = [{ x, y, hx, hy, cos, sin, radius: Math.min(hx, hy) * 0.1, color: BODY[kind], metal: METAL, cap, pad: 0 }];
    const cathode = kind === "diode" && part.pads.findIndex((p) => /^(K|C|CATHODE)$/i.test(p.name));
    if (kind === "diode" && cathode >= 0) {
      const at = (cathode ? 1 : -1) * (hx - cap) * 0.62;
      out.push({ x: x + cos * at, y: y + sin * at, hx: (hx - cap) * 0.13, hy: hy * 0.94, cos, sin, radius: 0, color: MARKING, metal: MARKING, cap: 0, pad: 0 });
    }
    return out;
  }

  // The direction most pads line up with, within a quarter turn.
  function frameOf(shapes) {
    const votes = new Map();
    for (const o of shapes) {
      if (o.radius > 0 && o.hx === o.hy) continue;
      const turn = Math.PI / 2;
      const angle = Math.round((((Math.atan2(o.sin, o.cos) % turn) + turn) % turn) * 500) % Math.round(turn * 500);
      votes.set(angle, (votes.get(angle) || 0) + 1);
    }
    const best = [...votes].sort((p, q) => q[1] - p[1])[0];
    return best ? best[0] / 500 : 0;
  }

  function chip(part) {
    const shapes = part.pads.map((p) => p.shape);
    if (shapes.length > 3 && new Set(part.pads.map((p) => p.net)).size === 1) return [];
    const angle = frameOf(shapes);
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const lo = [Infinity, Infinity];
    const hi = [-Infinity, -Infinity];
    const edge = { lo: [null, null], hi: [null, null] };
    const at = (o) => [o.x * cos + o.y * sin, o.y * cos - o.x * sin];
    const size = (o, k) => (k ? reach(o, -sin, cos) : reach(o, cos, sin));
    for (const o of shapes) {
      const p = at(o);
      for (const k of [0, 1]) {
        if (p[k] - size(o, k) < lo[k]) [lo[k], edge.lo[k]] = [p[k] - size(o, k), o];
        if (p[k] + size(o, k) > hi[k]) [hi[k], edge.hi[k]] = [p[k] + size(o, k), o];
      }
    }
    // Leads stick out of the body. Other pads lie below it, with a margin.
    for (const k of [0, 1]) {
      const inset = (o) => (size(o, k) > size(o, 1 - k) * 1.15 ? size(o, k) : size(o, k) * -0.35);
      const [a, b] = [inset(edge.lo[k]), inset(edge.hi[k])];
      if (hi[k] - lo[k] - a - b > (hi[k] - lo[k]) * 0.3) {
        lo[k] += a;
        hi[k] -= b;
      }
    }
    const [hx, hy] = [0, 1].map((k) => (hi[k] - lo[k]) / 2);
    if (Math.min(hx, hy) < 2) return [];
    const mid = [0, 1].map((k) => (hi[k] + lo[k]) / 2);
    const place = (p) => ({ x: p[0] * cos - p[1] * sin, y: p[0] * sin + p[1] * cos });
    const sizes = shapes.map((o) => Math.min(o.hx, o.hy)).sort((p, q) => p - q);
    const pad = sizes[sizes.length >> 1];
    const color = shapes.length >= LIDDED_PINS ? BODY.lidded : /^[XY]\d/i.test(part.name) && shapes.length <= 6 ? BODY.crystal : BODY.chip;
    const common = { cos, sin, cap: 0, pad };
    const out = [{ ...place(mid), hx, hy, radius: Math.min(hx, hy, 40) * 0.06, color, metal: color, ...common }];
    const first = part.pads.find((p) => p.name === "1" || p.name === "A1");
    if (first && shapes.length > 4) {
      const r = Math.min(Math.min(hx, hy) * 0.09, 12);
      const p = at(first.shape);
      const spot = [0, 1].map((k) => Math.min(Math.max(p[k], lo[k] + r * 2.4), hi[k] - r * 2.4));
      out.push({ ...place(spot), hx: r, hy: r, radius: r, color: MARKING, metal: MARKING, ...common });
    }
    return out;
  }

  /* A body between two rows of bent legs, such as SOT-23 or SO-8. Returns null
   * for other layouts and for packages without legs, whose rows lie close. */
  function legged(part) {
    const count = part.pads.length;
    if (count < 3 || count === 4 || count > 20 || /^(J|CN|CON|X|Y|RN|RP|L|T)[A-Z]*\d/i.test(part.name)) return null;
    const shapes = part.pads.map((p) => p.shape);
    const angle = frameOf(shapes);
    for (const turn of [0, Math.PI / 2]) {
      const cos = Math.cos(angle + turn);
      const sin = Math.sin(angle + turn);
      const pins = shapes.map((o) => ({ u: o.x * cos + o.y * sin, v: o.y * cos - o.x * sin, long: reach(o, cos, sin), wide: reach(o, -sin, cos) }));
      const us = pins.map((p) => p.u);
      const [lo, hi] = [Math.min(...us), Math.max(...us)];
      const long = Math.max(...pins.map((p) => p.long));
      const wides = pins.map((p) => p.wide);
      if (pins.some((p) => Math.min(p.u - lo, hi - p.u) > 3)) continue;
      if (hi - lo - 2 * long < Math.max(long, 20) || Math.max(...wides) > Math.min(...wides) * 1.7) continue;
      const middle = (lo + hi) / 2;
      const rows = [pins.filter((p) => p.u < middle), pins.filter((p) => p.u > middle)];
      if (Math.abs(rows[0].length - rows[1].length) > 1) continue;
      const vs = pins.map((p) => p.v).sort((p, q) => p - q);
      const steps = rows.flatMap((r) => r.map((p) => p.v).sort((p, q) => p - q).map((v, i, l) => (i ? v - l[i - 1] : Infinity)));
      // Three legs: the single one sits opposite the gap between the other two.
      const pitch = Math.min(...steps) / (count === 3 ? 2 : 1);
      if (!(pitch > 4 && pitch < 110)) continue;
      const half = ((hi - lo) / 2) * (count > 6 ? 0.75 : 0.62);
      const place = (u, v) => ({ x: u * cos - v * sin, y: u * sin + v * cos, cos, sin });
      const out = pins.map((p) => {
        const way = Math.sign(p.u - middle);
        const from = middle + way * half;
        const to = p.u + way * p.long * 0.3;
        return { ...place((from + to) / 2, p.v), hx: Math.abs(to - from) / 2, hy: Math.min(pitch * 0.2, p.wide * 0.9), radius: 0, color: METAL, metal: METAL, cap: 0, pad: 0 };
      });
      const hy = (vs[vs.length - 1] - vs[0] + pitch) / 2;
      const v = (vs[0] + vs[vs.length - 1]) / 2;
      out.push({ ...place(middle, v), hx: half, hy, radius: Math.min(half, hy) * 0.06, color: BODY.chip, metal: BODY.chip, cap: 0, pad: 0, main: true });
      const first = count > 3 ? part.pads.findIndex((p) => p.name === "1") : -1;
      if (first >= 0) {
        const r = Math.min(Math.min(half, hy) * 0.12, 8);
        const spot = place(middle + Math.sign(pins[first].u - middle) * (half - r * 2.2), Math.min(Math.max(pins[first].v, v - hy + r * 2.2), v + hy - r * 2.2));
        out.push({ ...spot, hx: r, hy: r, radius: r, color: MARKING, metal: MARKING, cap: 0, pad: 0 });
      }
      return out;
    }
    return null;
  }

  /* Boxes to draw for a part, lowest first. `cap` is the length of the metal
   * ends. `pad` is half the size of the pads below, which the body must not hide
   * from a close look, or 0 where the body leaves them readable. `main` marks the
   * body itself where it is not the first. */
  function shapesOf(part, nets) {
    if (part.pads.length < 2 || NO_BODY.test(part.name) || NO_BODY.test(part.package)) return [];
    return part.pads.length === 2 ? twoPins(part, nets) : legged(part) || chip(part);
  }

  return { shapesOf, kindOf };
})();

if (typeof module !== "undefined" && module.exports) module.exports = BoardComponents;
