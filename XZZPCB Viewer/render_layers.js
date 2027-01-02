/* The viewer itself: opening files, the view, what is visible, selecting and
 * searching. Parsing, folding, drawing and labels live in their own files. */

"use strict";

(() => {
  const BACKGROUND = "#0b0e13";
  const BODY = "#18212b";
  const MARK = "#ffe14d";
  const MARK_HIDDEN = "#8f8235"; // Marked pads on the side that is turned away
  const DIM = 0.22;
  const PICK_PX = 5;
  const MAX_JOINED = 400; // Pads of a net that still get connection lines
  const ROW = 26;

  const $ = (id) => document.getElementById(id);
  const canvas = $("pcb");
  const labels = $("labels");
  const ctx = labels.getContext("2d");
  const stage = $("stage");
  let renderer = null;

  // --- State -----------------------------------------------------------------
  let file = null; // { name, current, older, meta, useOlder }
  let scenes = {}; // drawn and folded
  let scene = null;
  let mode = "drawn"; // drawn, top, bottom
  const view = { k: 1, tx: 0, ty: 0, kFit: 1, turns: 0, mirror: false };
  const layerOn = new Map();
  let frontLayer = null;
  const options = {
    body: true, pads: true, components: true, seeThrough: true, vias: true, partOutlines: true, farSide: false, width: 1,
    partNames: true, padLabels: true, readings: true, viaLayers: true, boardText: true, partText: false,
    readable: true, measured: false, connections: true,
  };
  let selection = emptySelection();
  let hover = null;
  let tab = "parts";

  function emptySelection() {
    return { nets: new Set(), parts: new Set(), object: null, lines: [] };
  }

  const el = (tag, props = {}, ...children) => {
    const e = Object.assign(document.createElement(tag), props);
    e.append(...children.filter((c) => c !== null && c !== undefined && c !== ""));
    return e;
  };

  let status = 0;
  function say(text, warning = false, stay = false) {
    clearTimeout(status);
    $("status").textContent = text;
    $("status").className = warning ? "warning" : "";
    $("status").hidden = !text;
    if (text && !stay) status = setTimeout(() => ($("status").hidden = true), 9000);
  }

  // --- View ------------------------------------------------------------------
  // Linear part of the view: y points down on screen, then mirror, then turns.
  function basis() {
    const flip = view.mirror !== (mode === "bottom") ? -1 : 1;
    const c = [1, 0, -1, 0][view.turns];
    const s = [0, 1, 0, -1][view.turns];
    return [c * flip, s * flip, s, -c]; // x axis, then y axis
  }
  const turn = (x, y) => {
    const [a, b, c, d] = basis();
    return [a * x + c * y, b * x + d * y];
  };
  const toCss = (x, y) => {
    const [u, v] = turn(x, y);
    return [u * view.k + view.tx, v * view.k + view.ty];
  };
  const toScene = (x, y) => {
    const [a, b, c, d] = basis();
    const u = (x - view.tx) / view.k;
    const v = (y - view.ty) / view.k;
    return [a * u + b * v, c * u + d * v]; // The basis is orthogonal
  };
  const stageSize = () => [canvas.clientWidth || 1, canvas.clientHeight || 1];

  function centerOn(x, y, k = view.k) {
    const [w, h] = stageSize();
    view.k = Math.min(Math.max(k, view.kFit * 0.2), 400);
    const [u, v] = turn(x, y);
    view.tx = w / 2 - u * view.k;
    view.ty = h / 2 - v * view.k;
    requestRender();
  }

  function fitBox(lo, hi, share) {
    const [w, h] = stageSize();
    let [bw, bh] = [Math.max(hi[0] - lo[0], 1), Math.max(hi[1] - lo[1], 1)];
    if (view.turns % 2) [bw, bh] = [bh, bw];
    return [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, Math.min(w / bw, h / bh) * share];
  }

  function fit() {
    const [x, y, k] = fitBox(scene.bounds.lo, scene.bounds.hi, 0.95);
    view.kFit = k;
    centerOn(x, y, k);
  }

  // Brings boxes into view without zooming out from a close look.
  function reveal(shapes) {
    if (!shapes.length) return;
    const lo = [Infinity, Infinity];
    const hi = [-Infinity, -Infinity];
    for (const o of shapes) {
      const r = Math.max(o.hx, o.hy);
      lo[0] = Math.min(lo[0], o.x - r);
      lo[1] = Math.min(lo[1], o.y - r);
      hi[0] = Math.max(hi[0], o.x + r);
      hi[1] = Math.max(hi[1], o.y + r);
    }
    const [x, y, largest] = fitBox(lo, hi, 0.75);
    const wanted = Math.max(view.k, Math.min(largest, view.kFit * 5));
    centerOn(x, y, Math.min(largest, wanted));
  }

  function keepCenter(change) {
    const [w, h] = stageSize();
    const at = toScene(w / 2, h / 2);
    change();
    centerOn(...at);
  }

  // --- What is visible ----------------------------------------------------------
  // Folding can bring layers that the drawn board lacks. They start out shown.
  const isOn = (l) => layerOn.get(l) ?? !isCopper(l);
  const sideOf = (key) => {
    if (key === "pads:top" || key === "parts:top" || key === "C:top") return "top";
    if (key === "pads:bottom" || key === "parts:bottom" || key === "C:bottom") return "bottom";
    const layer = Number(key.slice(key.startsWith("pads:") ? 5 : 1));
    return [17, 19, 21].includes(layer) ? "top" : [18, 20, 22].includes(layer) ? "bottom" : null;
  };
  const turnedAway = (key) => mode !== "drawn" && sideOf(key) !== null && sideOf(key) !== mode;

  function shows(key) {
    if (turnedAway(key) && !options.farSide) return false;
    if (key[0] === "P") return options.partOutlines;
    // Bodies would cover the colors that show what was measured.
    if (key[0] === "C") return options.components && !options.measured && !turnedAway(key);
    if (key[0] === "L") return isOn(Number(key.slice(1)));
    if (key[0] === "V") {
      if (!options.vias) return false;
      const [from, to] = key.slice(1).split("-").map(Number);
      if (!scene.copper.length) return true;
      return scene.copper.some((l) => l >= from && l <= to && isOn(l));
    }
    if (key.startsWith("parts:")) return true;
    const layer = Number(key.slice(5));
    if (!options.pads) return false;
    return Number.isNaN(layer) || isOn(layer);
  }

  const layersIn = (s) => {
    const all = new Set();
    for (const key of s.groups.keys()) {
      const layer = key[0] === "L" ? Number(key.slice(1)) : key.startsWith("pads:") ? Number(key.slice(5)) : NaN;
      if (!Number.isNaN(layer)) all.add(layer);
    }
    for (const t of s.texts) if (!t.ref.part) all.add(t.ref.layer);
    return [...all].sort((a, b) => a - b);
  };
  const isCopper = (l) => l >= 1 && l <= BoardScene.BOTTOM;

  // The copper that lies on the outside of what is shown.
  function outerCopper() {
    const { copper } = scene;
    const outer = [copper[0], copper[copper.length - 1]];
    return mode === "top" ? [outer[0]] : mode === "bottom" ? [outer[1]] : outer;
  }

  function setCopper(layers) {
    for (const l of layersIn(scene)) if (isCopper(l)) layerOn.set(l, layers.includes(l));
  }

  // Copper from the inside of the board to the side that is looked at. With
  // both sides next to each other, each half has its own outer layer.
  function copperOrder() {
    const copper = layersIn(scene).filter(isCopper);
    if (mode === "top") copper.reverse();
    else if (mode === "drawn") {
      const depth = (i) => Math.min(i, copper.length - 1 - i);
      const rank = new Map(copper.map((l, i) => [l, depth(i) * 2 + (i * 2 < copper.length ? 0 : 1)]));
      copper.sort((a, b) => rank.get(b) - rank.get(a));
    }
    if (frontLayer !== null && copper.includes(frontLayer)) copper.push(copper.splice(copper.indexOf(frontLayer), 1)[0]);
    return copper;
  }

  function passes(dpr) {
    const marking = selection.nets.size + selection.parts.size > 0;
    const dim = marking ? DIM : 1;
    const out = [];
    const line = { minHalf: 0.5 * dpr, minAlpha: 0.55, width: 1, opacity: 1 };
    // Everything above the copper fades as one sheet, and so does the far side.
    const add = (group, extra = {}) => {
      if (!scene.groups.has(group) || !shows(group)) return;
      const pass = { ...line, group, sheet: "parts", ...extra };
      if (turnedAway(group)) Object.assign(pass, { sheet: "far side", opacity: 0.25 });
      out.push({ ...pass, opacity: pass.opacity * dim });
    };
    const copper = copperOrder();
    for (const l of copper) {
      const back = frontLayer !== null && l !== frontLayer;
      add(`L${l}`, { sheet: `L${l}`, width: options.width, opacity: back ? 0.25 : 0.92, minAlpha: 0.4 });
    }
    const pads = [...scene.groups.keys()].filter((k) => k.startsWith("pads:"));
    const vias = [...scene.groups.keys()].filter((k) => k[0] === "V");
    for (const key of ["P17", "P18", ...pads]) if (turnedAway(key)) add(key, { minAlpha: 0.35 });
    for (const l of layersIn(scene)) {
      if (isCopper(l) || l === 28 || l === 30) continue;
      add(`L${l}`, { sheet: `L${l}`, opacity: l >= 19 && l <= 26 ? 0.5 : 1, minAlpha: 0.9 });
    }
    for (const key of ["P18", "P17"]) if (!turnedAway(key)) add(key, { minAlpha: 0.35 });
    pads.sort((a, b) => (a === "pads:through" ? 1 : 0) - (b === "pads:through" ? 1 : 0));
    for (const key of pads) if (!turnedAway(key)) add(key, { minAlpha: 0.7 });
    for (const key of vias) add(key, { minAlpha: 0.15 });
    for (const key of ["C:bottom", "C:top"]) add(key, { sheet: "components", minHalf: 0.35 * dpr, minAlpha: 0.7 });
    for (const l of [30, 28]) add(`L${l}`, { sheet: "edge", opacity: 1, minHalf: 0.7 * dpr, minAlpha: 1 });
    if (marking) {
      const mark = (group, color) => {
        if (scene.groups.has(group)) out.push({ ...line, group, marked: true, mark: color, width: group[0] === "L" ? options.width : 1 });
      };
      // Traces on hidden layers keep their layer color, so the way through the
      // board stays readable.
      for (const l of copper) if (!shows(`L${l}`)) mark(`L${l}`, null);
      for (const l of copper) if (shows(`L${l}`)) mark(`L${l}`, MARK);
      for (const key of pads) if (options.pads && !shows(key)) mark(key, MARK_HIDDEN);
      for (const key of ["P17", "P18", ...pads]) if (shows(key)) mark(key, MARK);
      if (options.vias) for (const key of vias) mark(key, MARK);
    }
    return out;
  }

  // --- Rendering --------------------------------------------------------------
  let pending = false;
  function requestRender() {
    if (pending) return;
    pending = true;
    requestAnimationFrame(() => {
      pending = false;
      render();
    });
  }

  // Large pads are readable even with the whole board in view, where chips must
  // stay solid. So they only give way once the view is zoomed in from there.
  function chipFade() {
    if (!options.seeThrough) return 0;
    const t = Math.min(Math.max((view.k / view.kFit - 2.5) / 1.5, 0), 1);
    return t * t * (3 - 2 * t);
  }

  function render() {
    if (!scene || !renderer) return;
    const dpr = window.devicePixelRatio || 1;
    const [w, h] = stageSize();
    for (const c of [canvas, labels]) {
      if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
        c.width = Math.round(w * dpr);
        c.height = Math.round(h * dpr);
      }
    }
    const [a, b, c, d] = basis();
    const sx = (2 * view.k) / w;
    const sy = (-2 * view.k) / h;
    renderer.draw({
      background: BACKGROUND,
      body: options.body ? BODY : null,
      measured: options.measured,
      scale: view.k * dpr,
      clear: BoardLabels.CLEAR_PX * dpr,
      fade: chipFade(),
      view: new Float32Array([a * sx, b * sy, 0, c * sx, d * sy, 0, (2 * view.tx) / w - 1, 1 - (2 * view.ty) / h, 1]),
      passes: passes(dpr),
    });

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const looks = { fade: chipFade(), k: view.k, toCss, turn };
    if (options.connections) BoardLabels.drawConnections(ctx, looks, selection.lines);
    BoardLabels.draw(ctx, { scene, view: looks, size: [w, h], options, shows, selection, dimmed: selection.nets.size + selection.parts.size > 0 });
    if (selection.object) BoardLabels.drawFrame(ctx, looks, selection.object, "#ffffff");
    if (hover && hover.kind !== "trace") BoardLabels.drawFrame(ctx, looks, hover, "rgba(255, 255, 255, 0.6)", 1);
  }

  // --- Picking ------------------------------------------------------------------
  function pick(cssX, cssY) {
    const [x, y] = toScene(cssX, cssY);
    const reach = PICK_PX / view.k;
    const best = { pad: null, via: null, trace: null, part: null };
    const score = { pad: Infinity, via: Infinity, trace: Infinity, part: Infinity };
    const copper = copperOrder();
    for (const o of scene.grid.query(x - reach, y - reach, x + reach, y + reach)) {
      if (!shows(o.group) || (turnedAway(o.group) && o.kind !== "pad")) continue;
      const d = BoardScene.distance(o, x, y);
      if (d > (o.kind === "part" ? 0 : reach)) continue;
      let s = Math.max(d, 0) * 1e6;
      if (o.kind === "part") s = o.hx * o.hy;
      else if (o.kind === "trace") s -= copper.indexOf(o.ref.layer);
      else s += Math.min(o.hx, o.hy) + (turnedAway(o.group) ? 1e9 : 0);
      if (s < score[o.kind]) {
        score[o.kind] = s;
        best[o.kind] = o;
      }
    }
    // What lies under the pointer comes before what is only close to it.
    const inside = (o) => o && BoardScene.distance(o, x, y) <= 0;
    return (
      (inside(best.pad) && !turnedAway(best.pad.group) && best.pad) || [best.via, best.pad, best.trace].find(inside) || (inside(best.part) && best.part) || best.pad || best.via || best.trace
    );
  }

  // --- Selecting ------------------------------------------------------------------
  function applySelection() {
    renderer.setMarks([...selection.nets], [...selection.parts]);
    showDetails();
    for (const list of lists) list.refresh();
    requestRender();
  }

  function clearSelection() {
    selection = emptySelection();
    applySelection();
  }

  function selectNet(index, object = null, show = false) {
    const net = scene.nets.get(index);
    selection = emptySelection();
    selection.object = object;
    if (net && !net.open) {
      selection.nets.add(index);
      // Where the file has traces, they show the connection themselves.
      if (net.pads.length > 1 && net.pads.length <= MAX_JOINED && !net.traces) {
        selection.lines = BoardLabels.joinPoints(net.pads.map((p) => [p.shape.x, p.shape.y]));
      }
      if (show) reveal(net.pads.length ? net.pads.map((p) => p.shape) : scene.vias.filter((v) => v.ref.net === index));
    }
    selection.about = { net };
    applySelection();
  }

  function selectPart(part, show = false) {
    selection = emptySelection();
    selection.parts.add(part);
    selection.about = { part };
    if (show && part.box) {
      if (mode !== "drawn" && part.bottomSide !== (mode === "bottom")) setMode(part.bottomSide ? "bottom" : "top");
      reveal([part.box]);
    }
    applySelection();
  }

  function selectPad(pad, show = false, shape = pad.shape) {
    if (show) reveal([shape]);
    selectNet(pad.net, shape);
    selection.about = { pad, net: scene.nets.get(pad.net), part: pad.part };
    showDetails();
  }

  function selectObject(o) {
    if (!o) clearSelection();
    else if (o.kind === "pad") selectPad(o.ref, false, o);
    else if (o.kind === "part") selectPart(o.ref);
    else {
      selectNet(o.ref.net, o.kind === "via" ? o : null);
      selection.about = { [o.kind]: o.ref, net: scene.nets.get(o.ref.net) };
      showDetails();
    }
  }

  // --- Facts about things -------------------------------------------------------------
  const netTitle = (net) => (!net ? "" : net.open ? "Not connected" : net.name);
  const padTitle = (pad) => (pad.part ? `${pad.part.name || "Part"} · pin ${pad.name || "?"}` : pad.name ? `Pad ${pad.name}` : pad.holeX ? "Hole" : "Test pad");
  const length = (v) => `${(v * 0.0254).toFixed(3)} mm`;
  const readingText = (pad) => pad.info.reading && (pad.info.fromNet ? `${pad.info.reading} (same net)` : pad.info.reading);

  function netFacts(net) {
    if (!net || net.open) return [];
    return [["Also called", net.alias === net.name ? "" : net.alias], ["Reading", net.reading], ["Voltage", net.voltage], ["Note", net.note]];
  }
  function padFacts(pad) {
    const outline = pad.shape;
    const shape = { 1: outline.hx === outline.hy ? "Round" : "Oval", 2: "Rectangular", 3: "Octagonal" }[pad.top.shape];
    return [
      ["Pin name", pad.info.alias],
      ["Reading", readingText(pad)],
      ["Pad", `${shape || "Pad"}, ${length(outline.hx * 2)} × ${length(outline.hy * 2)}`],
      ["Hole", pad.holeX ? length(pad.holeX / 10000) + (pad.holeY && pad.holeY !== pad.holeX ? ` × ${length(pad.holeY / 10000)}` : "") : ""],
    ];
  }
  const partFacts = (part) => [
    ["Value", part.info.value], ["Also called", part.info.alias === part.name ? "" : part.info.alias], ["Size", part.info.size], ["Package", part.package],
    ["Side", mode === "drawn" && !part.bottomSide ? "" : part.bottomSide ? "Bottom" : "Top"],
  ];

  function facts(rows) {
    const list = el("dl", { className: "facts" });
    for (const [name, value] of rows) if (value) list.append(el("dt", {}, name), el("dd", {}, value));
    return list;
  }
  const netLink = (net) => (!net || net.open ? netTitle(net) : el("button", { onclick: () => selectNet(net.index, null, true) }, net.name));
  const partLink = (part) => part && el("button", { onclick: () => selectPart(part, true) }, part.name || part.package || "Part");

  // --- Long lists -------------------------------------------------------------------
  const lists = new Set();
  // Only the rows in sight exist, so that lists with thousands of rows stay fast.
  class RowList {
    constructor(box, row) {
      this.box = box;
      this.row = row;
      this.items = [];
      this.inner = el("div", { className: "virtual" });
      box.replaceChildren(this.inner);
      box.onscroll = () => this.refresh();
      lists.add(this);
    }
    set(items) {
      this.items = items;
      this.inner.style.height = `${items.length * ROW}px`;
      this.box.scrollTop = 0;
      this.refresh();
    }
    refresh() {
      if (!this.box.isConnected) {
        lists.delete(this);
        return;
      }
      const first = Math.max(Math.floor(this.box.scrollTop / ROW) - 4, 0);
      const last = first + Math.ceil(this.box.clientHeight / ROW) + 8;
      this.inner.replaceChildren(
        ...this.items.slice(first, last).map((item, i) => {
          const r = this.row(item);
          r.classList.add("item");
          r.style.top = `${(first + i) * ROW}px`;
          return r;
        }),
      );
    }
  }

  const natural = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

  function partRow(part) {
    const row = el("button", { onclick: () => selectPart(part, true) }, el("b", {}, part.name || "(no name)"), el("span", {}, part.info.alias || part.info.value || part.package));
    row.classList.toggle("selected", selection.parts.has(part));
    return row;
  }
  function netRow(net) {
    const row = el("button", { onclick: () => selectNet(net.index, null, true) }, el("b", {}, net.name), el("span", {}, net.alias || net.note), el("span", { className: "end" }, net.voltage || net.reading || `${net.pads.length} pads`));
    row.classList.toggle("selected", selection.nets.has(net.index));
    return row;
  }

  function showList() {
    const query = $("search").value.trim().toLowerCase();
    const has = (...texts) => !query || texts.some((t) => t && t.toLowerCase().includes(query));
    const sorted = (items) => {
      const rank = (i) => (i.name.toLowerCase() === query ? 0 : i.name.toLowerCase().startsWith(query) ? 1 : 2);
      return items.sort((a, b) => (query ? rank(a) - rank(b) : 0) || natural.compare(a.name, b.name));
    };
    const parts = sorted(scene.board.parts.filter((p) => has(p.name, p.info.value, p.info.alias, p.package)));
    const nets = sorted([...scene.nets.values()].filter((n) => !n.open && (n.pads.length || n.vias || n.traces) && has(n.name, n.alias, n.note)));
    const names = [["parts", `Parts (${parts.length})`], ["nets", `Nets (${nets.length})`], ["board", "Board"]];
    $("tabs").replaceChildren(
      ...names.map(([id, text]) => {
        const b = el("button", { onclick: () => ((tab = id), showList()) }, text);
        b.classList.toggle("active", tab === id);
        return b;
      }),
    );
    lists.delete(showList.list);
    if (tab === "board") {
      $("list").onscroll = null;
      $("list").replaceChildren(boardInfo());
      return { parts, nets };
    }
    showList.list = new RowList($("list"), tab === "parts" ? partRow : netRow);
    showList.list.set(tab === "parts" ? parts : nets);
    if (!showList.list.items.length) $("list").append(el("p", { className: "quiet" }, "Nothing matches your search."));
    return { parts, nets };
  }

  function showDetails() {
    const box = $("details");
    const { pad, part, net, via, trace } = selection.about || {};
    box.hidden = !selection.about;
    if (box.hidden) return;
    const title = pad ? padTitle(pad) : part && !net ? part.name || "Part" : via ? "Via" : trace ? "Trace" : netTitle(net);
    const kind = pad || via || trace ? "" : net ? "net" : part ? "part" : "";
    const close = el("button", { onclick: clearSelection, title: "Clear the selection (Esc)", ariaLabel: "Clear the selection" }, "×");
    const rows = [];
    if (pad) rows.push(["Part", partLink(part)], ["Net", netLink(net)], ...padFacts(pad), ...netFacts(net).filter(([name]) => name !== "Reading"));
    else if (part && !net) rows.push(...partFacts(part), ["Pins", String(part.pads.length)]);
    else {
      if (via) rows.push(["Net", netLink(net)], ["Joins", `${BoardScene.layerName(via.from)} to ${BoardScene.layerName(via.to).toLowerCase()}`], ["Size", `${length(via.outer / 10000)}, hole ${length(via.inner / 10000)}`]);
      if (trace) rows.push(["Net", netLink(net)], ["Layer", BoardScene.layerName(trace.layer)], ["Width", trace.width ? length(trace.width / 10000) : ""]);
      rows.push(...netFacts(net));
    }
    box.replaceChildren(el("h1", {}, title, el("small", {}, kind), close), facts(rows));
    const pads = part && !net ? part.pads : net && !net.open ? net.pads : [];
    if (!pads.length) return;
    const pins = el("div", { className: "pins" });
    box.append(el("h2", {}, part && !net ? "Pins" : `${net.pads.length} pads on this net`), pins);
    const list = new RowList(pins, (p) => {
      const other = part && !net ? netTitle(scene.nets.get(p.net)) : "";
      const row = el("button", { onclick: () => selectPad(p, true) }, el("b", {}, part && !net ? p.name || "?" : padTitle(p)), el("span", {}, other), el("span", { className: "end" }, p.info.reading));
      row.classList.toggle("selected", p === pad);
      return row;
    });
    list.set([...pads].sort((a, b) => natural.compare(a.part?.name || "", b.part?.name || "") || natural.compare(a.name, b.name)));
  }

  function boardInfo() {
    const { board, meta, bounds } = scene;
    const box = el("div", { className: "board-info" });
    const mm = (i) => ((bounds.hi[i] - bounds.lo[i]) * 0.0254).toFixed(1);
    box.append(
      facts([
        ["File", file.name],
        [mode === "drawn" ? "Drawing" : "Board", `${mm(0)} × ${mm(1)} mm`],
        ["Parts", String(board.parts.length)],
        ["Pads", String(board.pads.length)],
        ["Vias", String(board.vias.length)],
        ["Copper", scene.copper.length ? `${scene.copper.length} layers with traces` : "No traces in this file"],
        ["Schematic", meta.schematic],
      ]),
    );
    for (const w of board.warnings) box.append(el("p", { className: "warning-text" }, w));
    if (file.older) {
      const swap = () => {
        file.useOlder = !file.useOlder;
        showBoard();
      };
      box.append(
        el("h2", {}, "Revisions"),
        el("p", {}, file.useOlder ? "You are looking at the older revision stored in this file. " : "This file also holds an older revision of the board. ", el("button", { className: "link", onclick: swap }, file.useOlder ? "Show the current one" : "Show it")),
      );
    }
    const pictures = [...new Set(board.images.map((i) => i.path.split(/[\\/]/).pop()))].filter(Boolean);
    if (pictures.length)
      box.append(el("h2", {}, "Background pictures"), el("p", { className: "quiet" }, "The file only names these pictures. They are not part of it, so they cannot be shown."), el("ul", {}, ...pictures.map((p) => el("li", {}, p))));
    const keys = [["Space", "Turn the board over"], ["R", "Rotate"], ["M", "Mirror"], ["F", "Show the whole board"], ["/", "Search"], ["Esc", "Clear the selection"]];
    const list = el("dl", { className: "facts" });
    for (const [key, text] of keys) list.append(el("dt", {}, el("kbd", {}, key)), el("dd", {}, text));
    box.append(el("h2", {}, "Keys"), list);
    return box;
  }

  // --- Layer panel ---------------------------------------------------------------------
  function check(text, on, change, color, round = false) {
    const swatch = color && el("span", { className: round ? "swatch round" : "swatch" });
    if (swatch) swatch.style.setProperty("--color", color);
    return el("div", { className: "row" }, el("label", {}, el("input", { type: "checkbox", checked: on, onchange: (e) => (change(e.target.checked), requestRender()) }), swatch, el("span", {}, text)));
  }
  const toggle = (text, key, color, round) => check(text, options[key], (v) => (options[key] = v), color, round);

  function showLayers() {
    const panel = $("layers");
    const all = layersIn(scene);
    const copper = all.filter(isCopper);
    const out = [];
    if (copper.length) {
      out.push(el("h2", {}, "Copper"));
      if (copper.length > 2) {
        const preset = (text, pickLayers) =>
          el("button", { onclick: () => (setCopper(pickLayers()), (frontLayer = null), showLayers(), requestRender()) }, text);
        out.push(el("div", { className: "segmented presets" }, preset("Outer", outerCopper), preset("All", () => copper), preset("None", () => [])));
      }
      for (const l of copper) {
        const row = check(BoardScene.layerName(l), isOn(l), (v) => layerOn.set(l, v), BoardScene.layerColor(l));
        const front = el("button", { className: "front", title: "Bring this layer to the front and fade the other copper layers" }, "Front");
        front.classList.toggle("active", frontLayer === l);
        front.onclick = () => {
          frontLayer = frontLayer === l ? null : l;
          if (frontLayer !== null) layerOn.set(l, true);
          showLayers();
          requestRender();
        };
        row.append(front);
        out.push(row);
      }
      const width = el("input", { type: "range", min: "0.2", max: "1", step: "0.1", value: String(options.width), oninput: (e) => ((options.width = Number(e.target.value)), (caption.textContent = widthText()), requestRender()) });
      const widthText = () => (options.width === 1 ? "Trace width: real size" : `Trace width: ${Math.round(options.width * 100)}%`);
      const caption = el("span", {}, widthText());
      out.push(el("label", { className: "slider" }, caption, width));
    }
    out.push(el("h2", {}, "Board"));
    if (scene.body.length) out.push(toggle("Board body", "body", BODY));
    out.push(toggle("Pads", "pads", BoardScene.PAD.signal), toggle("Components", "components", "#ab8b72"), toggle("See through chips up close", "seeThrough"), toggle("Part outlines", "partOutlines", BoardScene.PART_OUTLINE[17]));
    if (scene.vias.length) out.push(toggle("Vias", "vias", "#9aa4ae", true));
    for (const l of all.filter((n) => !isCopper(n))) out.push(check(l === 17 && mode === "drawn" && !all.includes(18) ? "Silkscreen" : BoardScene.layerName(l), isOn(l), (v) => layerOn.set(l, v), BoardScene.layerColor(l)));
    if (mode !== "drawn") out.push(toggle("Show the other side faintly", "farSide"));
    out.push(el("h2", {}, "Labels"), toggle("Part names", "partNames"), toggle("Pins and net names", "padLabels"));
    if (scene.measured) out.push(toggle("Readings", "readings"), toggle("Color measured pads", "measured", "#39ff88", true));
    if (scene.vias.length) out.push(toggle("Via layers", "viaLayers"));
    if (scene.texts.length) out.push(toggle("Text on the board", "boardText"), toggle("Text inside parts", "partText"), toggle("Turn text upright", "readable"));
    out.push(toggle("Connection lines", "connections"));
    panel.replaceChildren(...out);
  }

  // --- Opening boards --------------------------------------------------------------------
  function setScene(next) {
    scene = next;
    renderer.setScene(scene);
    hover = null;
    $("tip").hidden = true;
  }

  // The same part or net in the other drawing of the board.
  function carrySelection(from, to) {
    const { part, pad, net } = selection.about || {};
    selection = emptySelection();
    const twin = (p) => p && (to.byName.get(p.name) || [])[(from.byName.get(p.name) || []).indexOf(p)];
    const other = twin(pad ? pad.part : part);
    const otherPad = other && pad && other.pads.find((p) => p.name === pad.name);
    if (otherPad) selectPad(otherPad);
    else if (other && !net) selectPart(other);
    else if (net && to.nets.has(net.index)) selectNet(net.index);
    else applySelection();
  }

  function setMode(next) {
    if (next === mode || (next !== "drawn" && !scenes.folded)) return;
    const wasOuter = outerCopper().filter(Boolean);
    const on = scene.copper.filter((l) => isOn(l));
    const untouched = on.length === wasOuter.length && on.every((l) => wasOuter.includes(l));
    const before = scene;
    const flip = mode !== "drawn" && next !== "drawn";
    const apply = () => {
      mode = next;
      if (!flip) setScene(next === "drawn" ? scenes.drawn : scenes.folded);
      if (untouched) setCopper(outerCopper());
    };
    if (flip) keepCenter(apply);
    else {
      apply();
      fit();
      carrySelection(before, scene);
    }
    showSides();
    showLayers();
    showList();
    requestRender();
  }

  function showSides() {
    $("sides").hidden = !scenes.folded;
    for (const b of $("sides").children) b.classList.toggle("active", b.dataset.mode === mode);
    const [rotate, mirror] = ["rotate", "mirror"].map((a) => $("tools").querySelector(`[data-act=${a}]`));
    rotate.classList.toggle("active", view.turns !== 0);
    mirror.classList.toggle("active", view.mirror);
  }

  function showBoard() {
    const board = file.useOlder ? file.older : file.current;
    mode = "drawn";
    view.turns = 0;
    view.mirror = false;
    frontLayer = null;
    selection = emptySelection();
    scenes = { drawn: BoardScene.build(board, file.meta) };
    $("welcome").hidden = true;
    for (const id of ["layers", "browser", "tools"]) $(id).hidden = false;
    for (const act of ["layers", "browser"]) {
      const shown = window.innerWidth > 860;
      $(act).hidden = !shown;
      $("tools").querySelector(`[data-act=${act}]`).classList.toggle("active", shown);
    }
    setScene(scenes.drawn);
    layerOn.clear();
    for (const l of layersIn(scene)) layerOn.set(l, !isCopper(l));
    setCopper(outerCopper());
    options.measured = false;
    options.connections = true;
    $("search").value = "";
    $("title").textContent = file.name.replace(/\.(pcb|json)$/i, "");
    document.title = `${$("title").textContent} - XZZPCB Viewer`;
    tab = board.parts.length ? "parts" : "board";
    showLayers();
    showSides();
    showList();
    applySelection();
    fit();
    say(board.warnings.join(" "), true);
    // Finding the two sides takes longer than drawing, so it happens afterwards.
    const shown = scenes;
    setTimeout(() => {
      try {
        const plan = BoardFold.plan(board);
        const missing = BoardFold.missingHoles(board, plan);
        const folded = BoardFold.fold(board, plan);
        if (scenes === shown && missing.length) {
          scenes.drawn = BoardScene.build(board, file.meta, missing);
          const before = scene;
          setScene(scenes.drawn);
          if (selection.about) carrySelection(before, scene);
          requestRender();
        }
        if (folded && scenes === shown) {
          scenes.folded = BoardScene.build(folded, file.meta);
          showSides();
        }
      } catch (error) {
        console.error("The two sides could not be matched:", error);
      } finally {
        shown.ready = true;
      }
    }, 60);
  }

  async function open(source) {
    say(`Opening ${source.name}…`, false, true);
    await new Promise((done) => requestAnimationFrame(() => setTimeout(done)));
    try {
      const json = /\.json$/i.test(source.name);
      const parsed = json ? JsonImport.parse(JSON.parse(await source.text())) : XzzParser.parse(await source.arrayBuffer());
      const { board, older, trailer } = parsed;
      if (!board.parts.length && !board.segments.length && !board.pads.length && !board.arcs.length) throw new Error("This file holds no board.");
      file = { name: source.name, current: board, older, meta: XzzMetadata.parse(trailer), useOlder: false };
      say("");
      showBoard();
    } catch (error) {
      console.error(error);
      const known = /^This /.test(error.message);
      say(known ? error.message : `${source.name} could not be opened. It may be damaged or of another kind.`, true, true);
    }
  }

  // --- Interaction --------------------------------------------------------------------------
  const at = (e) => {
    const r = canvas.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };

  function zoomAt(x, y, factor) {
    const p = toScene(x, y);
    view.k = Math.min(Math.max(view.k * factor, view.kFit * 0.2), 400);
    const [u, v] = turn(...p);
    view.tx = x - u * view.k;
    view.ty = y - v * view.k;
    requestRender();
  }

  function showTip(o, x, y) {
    const tip = $("tip");
    tip.hidden = !o;
    if (!o) return;
    const net = scene.nets.get(o.ref.net);
    const rows = {
      pad: () => [padTitle(o.ref), [["Net", netTitle(net)], ...padFacts(o.ref).slice(0, 2), ...netFacts(net).filter(([n]) => n !== "Reading")]],
      part: () => [o.ref.name || "Part", partFacts(o.ref).slice(0, 4)],
      via: () => [netTitle(net), [["Via", `${BoardScene.layerName(o.from)} to ${BoardScene.layerName(o.to).toLowerCase()}`], ...netFacts(net)]],
      trace: () => [netTitle(net), [["Trace", BoardScene.layerName(o.ref.layer)], ...netFacts(net)]],
    };
    const [title, lines] = rows[o.kind]();
    tip.replaceChildren(el("strong", {}, title), facts(lines));
    const [w, h] = stageSize();
    tip.style.left = `${Math.min(x + 16, w - tip.offsetWidth - 8)}px`;
    tip.style.top = `${y + 20 + tip.offsetHeight > h ? y - tip.offsetHeight - 12 : y + 20}px`;
  }

  function setupPointer() {
    const pointers = new Map();
    let moved = 0;
    canvas.addEventListener("pointerdown", (e) => {
      if (!scene) return;
      canvas.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, at(e));
      if (pointers.size === 1) moved = 0;
      $("tip").hidden = true;
    });
    canvas.addEventListener("pointermove", (e) => {
      if (!scene) return;
      const now = at(e);
      const last = pointers.get(e.pointerId);
      if (!last) {
        const o = pick(...now);
        if (o !== hover) {
          hover = o;
          stage.classList.toggle("hit", !!o);
          requestRender();
        }
        showTip(o, ...now);
        return;
      }
      moved += Math.hypot(now[0] - last[0], now[1] - last[1]);
      if (pointers.size === 2) {
        const [, other] = [...pointers].find(([id]) => id !== e.pointerId);
        const gap = (p) => Math.max(Math.hypot(p[0] - other[0], p[1] - other[1]), 1);
        zoomAt(...other, gap(now) / gap(last));
      } else {
        view.tx += now[0] - last[0];
        view.ty += now[1] - last[1];
      }
      pointers.set(e.pointerId, now);
      if (moved > 4) stage.classList.add("dragging");
      requestRender();
    });
    const release = (e) => {
      if (!pointers.delete(e.pointerId)) return;
      stage.classList.remove("dragging");
      if (e.type === "pointerup" && !pointers.size && moved <= 4) selectObject(pick(...at(e)));
    };
    canvas.addEventListener("pointerup", release);
    canvas.addEventListener("pointercancel", release);
    canvas.addEventListener("pointerleave", () => {
      if (!hover) return;
      hover = null;
      $("tip").hidden = true;
      requestRender();
    });
    canvas.addEventListener(
      "wheel",
      (e) => {
        if (!scene) return;
        e.preventDefault();
        const step = e.deltaY * (e.deltaMode === 1 ? 20 : 1);
        zoomAt(...at(e), Math.exp(-Math.max(-120, Math.min(120, step)) * 0.0022));
        $("tip").hidden = true;
      },
      { passive: false },
    );
  }

  const actions = {
    rotate: () => keepCenter(() => (view.turns = (view.turns + 1) % 4)),
    mirror: () => keepCenter(() => (view.mirror = !view.mirror)),
    fit,
    image: saveImage,
    layers: () => togglePanel("layers"),
    browser: () => togglePanel("browser"),
  };

  function togglePanel(id) {
    const shown = $(id).toggleAttribute("hidden") === false;
    $("tools").querySelector(`[data-act=${id}]`).classList.toggle("active", shown);
  }

  function saveImage() {
    render();
    const out = el("canvas", { width: canvas.width, height: canvas.height });
    const c = out.getContext("2d");
    c.drawImage(canvas, 0, 0);
    c.drawImage(labels, 0, 0);
    out.toBlob((blob) => {
      const a = el("a", { href: URL.createObjectURL(blob), download: `${$("title").textContent}.png` });
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    });
  }

  function search(go) {
    tab = tab === "board" ? "parts" : tab;
    let { parts, nets } = showList();
    // Go to the other list when only that one has something.
    if (tab === "parts" && !parts.length && nets.length) tab = "nets";
    else if (tab === "nets" && !nets.length && parts.length) tab = "parts";
    else if (!go) return;
    ({ parts, nets } = showList());
    if (!go) return;
    if (tab === "parts" && parts.length) selectPart(parts[0], true);
    else if (tab === "nets" && nets.length) selectNet(nets[0].index, null, true);
  }

  function setup() {
    try {
      renderer = new GlRenderer(canvas);
      renderer.onrestore = applySelection;
    } catch (error) {
      console.error(error);
      say("Your browser cannot draw boards, because it does not offer WebGL 2. Try turning on hardware acceleration, or use another browser.", true, true);
      return;
    }
    $("file").onchange = (e) => {
      if (e.target.files[0]) open(e.target.files[0]);
      e.target.value = "";
    };
    $("sides").onclick = (e) => e.target.dataset.mode && setMode(e.target.dataset.mode);
    $("tools").onclick = (e) => {
      actions[e.target.dataset.act]?.();
      showSides();
    };
    $("search").oninput = () => search(false);
    $("search").onkeydown = (e) => e.key === "Enter" && search(true);
    setupPointer();
    new ResizeObserver(() => {
      requestRender();
      for (const list of lists) list.refresh();
    }).observe(stage);

    window.addEventListener("keydown", (e) => {
      if (e.altKey || e.ctrlKey || e.metaKey || !scene) return;
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName) && document.activeElement.type !== "checkbox") {
        if (e.key === "Escape") document.activeElement.blur();
        return;
      }
      const keys = {
        r: actions.rotate, m: actions.mirror, f: fit, escape: clearSelection, "/": () => $("search").focus(),
        " ": () => setMode(mode === "top" ? "bottom" : "top"),
      };
      const run = keys[e.key.toLowerCase()];
      if (!run) return;
      e.preventDefault();
      run();
      showSides();
    });

    for (const type of ["dragover", "dragleave", "drop"])
      window.addEventListener(type, (e) => {
        e.preventDefault();
        stage.classList.toggle("drop", type === "dragover");
        if (type === "drop" && e.dataTransfer.files[0]) open(e.dataTransfer.files[0]);
      });
  }

  // For looking into the viewer from the browser console.
  window.pcbDebug = {
    get scene() { return scene; },
    get scenes() { return scenes; },
    get selection() { return selection; },
    view, options, layerOn, setMode, selectNet, selectPart, selectPad, centerOn, fit, pick, render, showLayers,
  };

  setup();
})();
