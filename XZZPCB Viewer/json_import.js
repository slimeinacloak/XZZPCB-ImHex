/* Turns the JSON that ImHex exports with the XZZPCB patterns into the lists
 * xzz_parser.js produces. Older exports use other names for some fields. */

"use strict";

const JsonImport = (() => {
  // The first of these fields that the object has.
  const any = (o, ...names) => {
    for (const name of names) if (o[name] !== undefined && o[name] !== null) return o[name];
    return 0;
  };
  const text = (v) => (typeof v === "string" ? v.replace(/\0+$/, "").trim() : "");
  const SHAPES = { None: 0, Circular: 1, Rectangular: 2, Octagonal: 3 };

  const segment = (o, part) => ({ layer: o.layer, x1: o.x1, y1: o.y1, x2: o.x2, y2: o.y2, width: any(o, "scale"), net: any(o, "trace_net_index"), part });
  const arc = (o, part) => ({ layer: o.layer, x: any(o, "centre_x", "x1"), y: any(o, "centre_y", "y1"), r: any(o, "r"), start: any(o, "angle_start"), end: any(o, "angle_end"), width: any(o, "scale"), net: any(o, "net_index"), part });
  const rect = (o, part) => ({ layer: o.layer, x: o.centre_x, y: o.centre_y, x1: o.bl_corner_x, y1: o.bl_corner_y, x2: o.tr_corner_x, y2: o.tr_corner_y, rotation: any(o, "rotation"), net: any(o, "net_index"), part });
  const via = (o, part) => ({ x: o.x, y: o.y, outer: any(o, "outer_diameter", "outer_radius"), inner: any(o, "inner_diameter", "inner_radius"), from: o.layer_a_index, to: o.layer_b_index, net: any(o, "net_index"), text: text(o.via_text), part });
  const label = (o, part) => ({ layer: any(o, "layer"), x: any(o, "x", "pos_x"), y: any(o, "y", "pos_y"), height: any(o, "height", "font_size", "text_size"), stroke: any(o, "stroke_width", "font_scale"), rotation: any(o, "rotation"), font: any(o, "font"), mirrored: !!o.mirrored, text: text(any(o, "text", "label")), part });

  function pad(o, part) {
    const outline = (v) => ({
      w: any(v || o, "size_x", "height"),
      h: any(v || o, "size_y", "width"),
      shape: v ? (SHAPES[String(v.shape).split("::").pop()] ?? Number(v.shape) ?? 1) : 1,
    });
    const net = o.sub_parts?.[0] || o;
    return {
      layer: any(o, "layer", "un1"), x: o.x, y: o.y, holeX: any(o, "hole_size_x"), holeY: any(o, "hole_size_y"),
      rotation: any(o, "rotation", "pin_rotation"), name: text(any(o, "name", "pin_name")),
      top: outline(o.top), inner: outline(o.inner), bottomOutline: outline(o.bottom),
      net: any(net, "net_index"), reading: text(any(net, "reading", "diode_reading")), part,
    };
  }

  const READERS = [
    ["SEGMENT", "segments", segment],
    ["ARC", "arcs", arc],
    ["RECTANGLE", "rects", rect],
    ["VIA", "vias", via],
    ["TEXT", "texts", label],
    ["LABEL", "texts", label],
    ["TEST_PAD", "pads", pad],
    ["PAD", "pads", pad],
    ["PIN", "pads", pad],
  ];
  const OLD_KINDS = { sub_type_05: "SEGMENT", sub_type_06: "TEXT", sub_type_09: "PAD" };

  function add(board, block, part) {
    for (const [name, list, read] of READERS) {
      const source = block[name];
      if (!source) continue;
      const item = read(source, part);
      board[list].push(item);
      if (part && part[list]) part[list].push(item);
    }
  }

  function addPart(board, data) {
    const source = data.parsed_data || data;
    const blocks = source.sub_blocks;
    if (!Array.isArray(blocks)) return;
    const head = source.header || source;
    const part = {
      layer: any(head, "layer"), x: any(head, "x", "part_x"), y: any(head, "y", "part_y"), rotation: any(head, "rotation", "part_rotation"),
      showName: head.show_name ?? true, showValue: head.show_comment ?? false, package: text(any(head, "footprint", "part_group_name")), pads: [], texts: [],
    };
    board.parts.push(part);
    for (const block of blocks) add(board, OLD_KINDS[block.type] ? { [OLD_KINDS[block.type]]: block } : block, part);
    XzzParser.namePart(part);
  }

  function parse(json) {
    const board = XzzParser.emptyBoard();
    const blocks = json?.main_data_block;
    if (!Array.isArray(blocks)) throw new Error("This JSON file does not hold a board.");
    for (const block of blocks) {
      if (block.DATA) addPart(board, block.DATA);
      else if (block.PART) addPart(board, block.PART);
      else add(board, block, null);
    }
    for (const net of json.nets?.net || []) board.nets.set(net.index, text(net.name));
    for (const [index, name] of Object.entries(json.net_index_map || {})) board.nets.set(Number(index), name);
    return { board, older: null, trailer: new Uint8Array(0) };
  }

  return { parse };
})();
