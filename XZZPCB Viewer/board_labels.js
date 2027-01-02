/* Draws everything made of text on a 2D canvas above the board: names, net
 * names and readings on pads, stored texts, via layers, and the lines and frames
 * that mark a selection. */

"use strict";

const BoardLabels = (() => {
  const CLEAR_PX = 6; // Pads of this half size show through the chip above them
  const SANS = "'Arial Narrow', 'Roboto Condensed', 'Helvetica Neue', Arial, sans-serif";
  const MONO = "'DejaVu Sans Mono', Menlo, Consolas, monospace";
  // Stored text runs 0.83 times its height per letter, which a monospaced font
  // reaches at this size relative to the height of its capitals.
  const TEXT_SIZE = 1.39;
  const SMALLEST = 7;

  const widths = new Map();
  let measure = null;
  // Width of a text at font size 1.
  function widthOf(text) {
    let w = widths.get(text);
    if (w === undefined) {
      if (!measure) {
        measure = document.createElement("canvas").getContext("2d");
        measure.font = `100px ${SANS}`;
      }
      w = measure.measureText(text).width / 100;
      if (widths.size > 50000) widths.clear();
      widths.set(text, w);
    }
    return w;
  }

  /* `view` has k (pixels per mil), toCss(x, y) and turn(x, y), which turns a
   * direction. `shows(group)` tells whether a group is visible. */
  function draw(ctx, { scene, view, size, options, shows, selection, dimmed }) {
    const { k } = view;
    const visible = (x, y, reach) => x > -reach && y > -reach && x < size[0] + reach && y < size[1] + reach;
    // Half extents on screen of a box that is turned with the view.
    const extent = (o) => {
      const [ax, ay] = view.turn(o.cos, o.sin);
      const [bx, by] = view.turn(-o.sin, o.cos);
      return [(Math.abs(ax) * o.hx + Math.abs(bx) * o.hy) * k, (Math.abs(ay) * o.hx + Math.abs(by) * o.hy) * k];
    };

    if (options.boardText) drawTexts(ctx, scene, view, options, shows, visible, dimmed);

    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    const labelled = new Set(); // Pads that carry a label
    ctx.lineJoin = "round";
    if (options.padLabels || options.readings) {
      for (const o of [...scene.board.pads.map((p) => p.shape), ...scene.twins]) {
        const pad = o.ref;
        if (Math.min(o.hx, o.hy) * k < 6 || !shows(o.group)) continue;
        const [x, y] = view.toCss(o.x, o.y);
        if (!visible(x, y, Math.max(o.hx, o.hy) * k)) continue;
        const net = scene.nets.get(pad.net);
        const marked = selection.nets.has(pad.net) || selection.parts.has(pad.part);
        const body = pad.part?.body && shows(pad.part.bottomSide ? "C:bottom" : "C:top") ? pad.part.body : null;
        // Nothing to label while the chip above still hides the pad.
        if (body?.pad > 0 && !marked && (!options.seeThrough || body.pad * k < CLEAR_PX * 0.8) && BoardScene.distance(body, o.x, o.y) < 0) continue;
        ctx.globalAlpha = dimmed && !marked ? 0.3 : 1;
        const measured = options.measured && (pad.info.reading || net.voltage || net.note || net.alias);
        const light = !marked && !measured && (net.open || net.ground);
        ctx.fillStyle = light ? "#f2f5f8" : "#14100a";
        // Keeps the letters apart from a via inside the pad.
        const covered = body?.cap > 0;
        if (covered && !marked) ctx.fillStyle = "#14100a";
        ctx.strokeStyle = covered && !marked ? "#cfd1d4" : marked ? "#ffe14d" : measured ? "#39ff88" : net.open ? BoardScene.PAD.open : net.ground ? BoardScene.PAD.ground : BoardScene.PAD.signal;
        if (padLabel(ctx, pad, net, options, x, y, extent(o), o)) labelled.add(pad);
      }
    }
    ctx.globalAlpha = 1;

    if (options.viaLayers) {
      for (const o of scene.vias) {
        const r = o.hx * k;
        if (r < 9 || !shows(o.group)) continue;
        if (o.pads?.some((pad) => labelled.has(pad))) continue;
        const [x, y] = view.toCss(o.x, o.y);
        if (!visible(x, y, r)) continue;
        ctx.globalAlpha = dimmed && !selection.nets.has(o.ref.net) ? 0.3 : 1;
        ctx.font = `${Math.min(r * 0.62, 15).toFixed(1)}px ${SANS}`;
        ctx.fillStyle = "#ffffff";
        const short = (l) => (l === 1 ? "T" : l === BoardScene.BOTTOM ? "B" : l);
        ctx.fillText(`${short(o.from)}-${short(o.to)}`, x, y);
      }
    }

    ctx.globalAlpha = 1;

    if (options.partNames) {
      for (const part of scene.board.parts) {
        const { box } = part;
        if (!box || !part.name) continue;
        const long = Math.max(box.hx, box.hy) * 2 * k;
        if (long < 16 || !shows(part.bottomSide ? "parts:bottom" : "parts:top")) continue;
        const [x, y] = view.toCss(box.x, box.y);
        if (!visible(x, y, long)) continue;
        ctx.globalAlpha = dimmed && !selection.parts.has(part) ? 0.25 : 1;
        partName(ctx, part, x, y, extent({ ...box, cos: 1, sin: 0 }), part.pads.filter((p) => labelled.has(p)), view);
      }
      ctx.globalAlpha = 1;
    }
  }

  function padLabel(ctx, pad, net, options, x, y, [ex, ey], o) {
    const round = o.radius > 0 && o.hx === o.hy;
    const room = round ? 1.5 : 1.86;
    let w = ex * room;
    let h = ey * room;
    const turned = h > w * 1.5;
    if (turned) [w, h] = [h, w];
    const pin = options.padLabels && (pad.part || !net.open) ? pad.name : "";
    const name = options.padLabels && !net.open ? net.alias || net.name : "";
    const reading = options.readings ? pad.info.reading : "";
    const choices = [
      [pin, name, reading],
      [name, reading],
      [name],
      [reading],
      [pin],
    ];
    for (const choice of choices) {
      const lines = choice.filter(Boolean);
      if (!lines.length) continue;
      const fits = Math.min(h / (lines.length * 1.1), 15, ...lines.map((l) => w / widthOf(l)));
      if (fits < SMALLEST) continue;
      ctx.font = `${fits.toFixed(1)}px ${SANS}`;
      if (turned) {
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(-Math.PI / 2);
        x = y = 0;
      }
      ctx.lineWidth = fits / 4;
      lines.forEach((l, i) => {
        const dy = y + (i - (lines.length - 1) / 2) * fits * 1.08;
        ctx.strokeText(l, x, dy);
        ctx.fillText(l, x, dy);
      });
      if (turned) ctx.restore();
      return true;
    }
    return false;
  }

  // `labelled` are the pads of the part that carry labels of their own.
  function partName(ctx, part, x, y, [ex, ey], labelled, view) {
    const few = part.pads.length <= 4;
    const size = widthOf(part.name);
    const most = few ? 14 : 20;
    let turned = ey > ex * 1.3;
    let [w, h] = turned ? [ey * 2, ex * 2] : [ex * 2, ey * 2];
    let font = Math.min(h * 0.62, (w * 0.9) / size, most);
    let dy = 0;
    if (labelled.length && few) {
      // Pads of a small part leave only the gap between them.
      let gapX = 2 * ex;
      let gapY = 2 * ey;
      for (const { shape: o } of part.pads) {
        const [px, py] = view.toCss(o.x, o.y);
        const [ax, ay] = view.turn(o.cos, o.sin);
        const [bx, by] = view.turn(-o.sin, o.cos);
        const clearX = Math.abs(px - x) - (Math.abs(ax) * o.hx + Math.abs(bx) * o.hy) * view.k;
        const clearY = Math.abs(py - y) - (Math.abs(ay) * o.hx + Math.abs(by) * o.hy) * view.k;
        if (clearX > clearY) gapX = Math.min(gapX, 2 * clearX);
        else gapY = Math.min(gapY, 2 * clearY);
      }
      const flat = Math.min(gapY * 0.85, (gapX * 0.92) / size, most);
      const upright = Math.min(gapX * 0.85, (gapY * 0.92) / size, most);
      turned = upright > flat;
      font = Math.max(upright, flat);
      [w, h] = turned ? [gapY, gapX] : [gapX, gapY];
    }
    const covered = labelled.some(({ shape: o }) => BoardScene.distance(o, part.box.x, part.box.y) < 0);
    if (covered || font < SMALLEST) {
      if (!labelled.length) return;
      // No room in the middle: the name sits on the upper edge of the part.
      turned = false;
      font = Math.min(11, (ex * 2) / size);
      dy = -ey;
      h = 0;
    }
    if (font < SMALLEST) return;
    ctx.save();
    ctx.translate(x, y);
    if (turned) ctx.rotate(-Math.PI / 2);
    const line = (text, size, at, color) => {
      ctx.font = `600 ${size.toFixed(1)}px ${SANS}`;
      ctx.lineWidth = Math.max(size / 4, 2);
      ctx.strokeStyle = "rgba(8, 11, 15, 0.85)";
      ctx.strokeText(text, 0, at);
      ctx.fillStyle = color;
      ctx.fillText(text, 0, at);
    };
    const value = part.info.value && part.info.value !== part.name ? part.info.value : "";
    const small = value ? Math.min(font * 0.8, (w * 0.9) / widthOf(value)) : 0;
    const both = small >= SMALLEST && (font + small) * 1.15 < h;
    line(part.name, font, both ? -small * 0.55 : dy, "#ffffff");
    if (both) line(value, small, font * 0.55, "#ffcf9a");
    ctx.restore();
  }

  function drawTexts(ctx, scene, view, options, shows, visible, dimmed) {
    const { k } = view;
    ctx.globalAlpha = dimmed ? 0.3 : 1;
    ctx.textBaseline = "alphabetic";
    for (const t of scene.texts) {
      const inPart = !!t.ref.part;
      if (inPart ? !options.partText : false) continue;
      const height = t.height * k;
      if (height < 3.5 || !shows(t.group)) continue;
      const font = height * TEXT_SIZE;
      ctx.font = `${t.bold ? "bold " : ""}${font.toFixed(1)}px ${MONO}`;
      const length = ctx.measureText(t.text).width;
      // Directions in which the letters run and stand on screen
      const side = t.mirrored ? -1 : 1;
      const [ux, uy] = view.turn(Math.cos(t.angle) * side, Math.sin(t.angle) * side);
      const [vx, vy] = view.turn(-Math.sin(t.angle), Math.cos(t.angle));
      const [ax, ay] = view.toCss(t.x, t.y);
      const x = ax + (ux * length + vx * height) / 2;
      const y = ay + (uy * length + vy * height) / 2;
      if (!visible(x, y, length + height)) continue;
      ctx.fillStyle = t.color;
      ctx.save();
      ctx.textAlign = "center";
      if (options.readable) {
        // Mirrored and upside-down texts are turned in place so they can be read.
        let angle = Math.atan2(uy, ux);
        if (angle > Math.PI / 2 + 0.01) angle -= Math.PI;
        else if (angle <= -Math.PI / 2 - 0.01) angle += Math.PI;
        ctx.translate(x, y);
        ctx.rotate(angle);
      } else ctx.transform(ux, uy, -vx, -vy, x, y);
      ctx.fillText(t.text, 0, height / 2);
      ctx.restore();
    }
    ctx.globalAlpha = 1;
  }

  // Shortest set of lines that joins all points (Prim's algorithm).
  function joinPoints(points) {
    const from = points.map(() => 0);
    const reach = points.map((p) => Math.hypot(p[0] - points[0][0], p[1] - points[0][1]));
    const done = points.map((_, i) => i === 0);
    const out = [];
    for (let n = 1; n < points.length; n++) {
      let next = -1;
      for (let i = 0; i < points.length; i++) if (!done[i] && (next < 0 || reach[i] < reach[next])) next = i;
      done[next] = true;
      out.push([points[from[next]], points[next]]);
      for (let i = 0; i < points.length; i++) {
        const d = Math.hypot(points[i][0] - points[next][0], points[i][1] - points[next][1]);
        if (!done[i] && d < reach[i]) {
          reach[i] = d;
          from[i] = next;
        }
      }
    }
    return out;
  }

  function drawConnections(ctx, view, lines) {
    ctx.strokeStyle = "rgba(255, 225, 77, 0.55)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const [a, b] of lines) {
      ctx.moveTo(...view.toCss(...a));
      ctx.lineTo(...view.toCss(...b));
    }
    ctx.stroke();
  }

  // A frame around a pad, via or part.
  function drawFrame(ctx, view, o, color, gap = 3) {
    const [ax, ay] = view.turn(o.cos, o.sin);
    const [bx, by] = view.turn(-o.sin, o.cos);
    const [x, y] = view.toCss(o.x, o.y);
    const hx = o.hx * view.k + gap;
    const hy = o.hy * view.k + gap;
    ctx.save();
    ctx.transform(ax, ay, bx, by, x, y);
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(-hx, -hy, hx * 2, hy * 2, o.radius ? o.radius * view.k + gap : 2);
    ctx.stroke();
    ctx.restore();
  }

  return { CLEAR_PX, draw, drawConnections, drawFrame, joinPoints };
})();
