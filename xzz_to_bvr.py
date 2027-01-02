"""Convert XZZPCB .pcb boardview files into BVR3 (BVRAW_FORMAT_3) files."""

import argparse
import math
import os
import struct
import sys
from collections import Counter

import obdata

# XZZ stores coordinates in 1/10000 mil, BVR in mils.
UNIT = 10000
OUTLINE_LAYER = 28
# Openings inside the board, such as the one for the cameras.
CUTOUT_LAYER = 30
# Pin layer values: 1 is the top copper layer, 16 the bottom, 34 a through-hole.
BOTTOM_LAYER = 16
THROUGH_LAYER = 34
V6_MARKER = obdata.main_header
ARC_STEP_DEG = 10
# Line ends this close are one corner. Some cutouts have lines hardly longer.
CORNER_TOLERANCE = UNIT / 2
# Wider gaps leave a cutout open.
MAX_GAP = 15 * UNIT
MIN_CUTOUT = 10 * UNIT
# Area for each stray pin in a cutout. Real board area holds far more pins.
AREA_PER_STRAY_PIN = 20_000 * UNIT**2


def u32(buf, pos):
    return struct.unpack_from("<I", buf, pos)[0]


def i32(buf, pos):
    return struct.unpack_from("<i", buf, pos)[0]


def text(raw):
    return obdata.translate_bytes_failover(raw).strip("\x00").strip()


def de_xor(data):
    """XOR covers everything before the post-v6 marker, which is stored in the clear."""
    data = bytearray(data)
    key = data[0x10]
    if key == 0:
        return data
    end = data.find(V6_MARKER)
    if end == -1:
        end = len(data)
    data[:end] = bytes(b ^ key for b in data[:end])
    return data


def parse_nets(data):
    start = u32(data, 0x28) + 0x20
    size = u32(data, start)
    pos = start + 4
    nets = {}
    while pos < start + 4 + size:
        entry_size = u32(data, pos)
        if entry_size < 8:
            break
        nets[u32(data, pos + 4)] = text(data[pos + 8 : pos + entry_size])
        pos += entry_size
    return nets


def parse_pin(block, pos, end):
    pin = {
        "layer": u32(block, pos),
        "x": i32(block, pos + 4),
        "y": i32(block, pos + 8),
        "rotation": i32(block, pos + 16),
    }
    name_size = u32(block, pos + 20)
    pos += 24
    pin["name"] = text(block[pos : pos + name_size])
    pos += name_size
    pin["height"] = u32(block, pos)
    pin["width"] = u32(block, pos + 4)
    # Three pad outlines (two sizes and a shape) and 5 more bytes
    pos += 32
    pin["net"] = u32(block, pos)
    pos += 4
    pin["diode"] = ""
    # The reading is absent when the net index ends the block.
    if pos < end:
        size = u32(block, pos)
        pin["diode"] = text(block[pos + 4 : pos + 4 + size])
    return pin


def parse_part(block):
    part_size = u32(block, 0)
    part = {
        "name": "",
        "lines": [],
        "pins": [],
    }
    group_size = u32(block, 22)
    part["package"] = text(block[26 : 26 + group_size])
    pos = 26 + group_size
    end = min(4 + part_size, len(block))
    while pos < end:
        kind = block[pos]
        if kind not in (1, 5, 6, 9):
            break
        size = u32(block, pos + 1)
        body = pos + 5
        if kind == 5:
            part["lines"].append(struct.unpack_from("<4i", block, body + 4))
        elif kind == 6:
            label_size = u32(block, body + 26)
            label = text(block[body + 30 : body + 30 + label_size])
            if label and not part["name"]:
                part["name"] = label
        elif kind == 9:
            part["pins"].append(parse_pin(block, body, body + size))
        pos = body + size
    return part


def arc_segments(cx, cy, r, start, end):
    """Angles are in 1/10000 degree, counter-clockwise from start to end."""
    start_deg = start / UNIT
    sweep = (end - start) / UNIT % 360
    if sweep == 0:
        sweep = 360
    steps = max(2, math.ceil(sweep / ARC_STEP_DEG))
    points = []
    for step in range(steps + 1):
        angle = math.radians(start_deg + sweep * step / steps)
        points.append((cx + r * math.cos(angle), cy + r * math.sin(angle)))
    return [(*points[i], *points[i + 1]) for i in range(steps)]


def parse_board(data):
    data = de_xor(data)
    nets = parse_nets(data)
    board = {"nets": nets, "parts": [], "outline": [], "outline_points": [], "cutouts": [], "test_pads": []}

    start = u32(data, 0x20) + 0x20
    pos = start + 4
    end = min(pos + u32(data, start), len(data))
    while pos + 5 <= end:
        if u32(data, pos) == 0:
            pos += 4
            continue
        kind = data[pos]
        size = u32(data, pos + 1)
        body = pos + 5
        block = data[body : body + size]
        if kind == 1 and u32(block, 0) == OUTLINE_LAYER:
            _, cx, cy, r, a_start, a_end = struct.unpack_from("<I5i", block, 0)
            board["outline"].extend(arc_segments(cx, cy, r, a_start, a_end))
            board["outline_points"].append((cx, cy))
        elif kind == 5 and u32(block, 0) == OUTLINE_LAYER:
            board["outline"].append(struct.unpack_from("<4i", block, 4))
            board["outline_points"] += [board["outline"][-1][:2], board["outline"][-1][2:]]
        elif kind == 1 and u32(block, 0) == CUTOUT_LAYER:
            board["cutouts"].append(arc_segments(*struct.unpack_from("<5i", block, 4)))
        elif kind == 5 and u32(block, 0) == CUTOUT_LAYER:
            board["cutouts"].append([struct.unpack_from("<4i", block, 4)])
        elif kind == 7:
            board["parts"].append(parse_part(obdata.decrypt_with_des(bytes(block))))
        elif kind == 9:
            name_size = u32(block, 20)
            board["test_pads"].append(
                {
                    "x": i32(block, 4),
                    "y": i32(block, 8),
                    "drill": u32(block, 12),
                    "width": u32(block, 24 + name_size),
                    "height": u32(block, 28 + name_size),
                    "name": text(block[24 : 24 + name_size]),
                    "net": u32(block, 56 + name_size),
                }
            )
        pos = body + size
    return board, data


def pin_side(pin, side):
    return "O" if pin["layer"] == THROUGH_LAYER else side


def bbox(points):
    xs, ys = zip(*points)
    return min(xs), min(ys), max(xs), max(ys)


MIRROR_TOLERANCE = 2 * UNIT


def find_mirror(board):
    """Most files draw the bottom side as a mirrored copy of the board next to
    the top side, not always aligned with it. Returns (axis, in_bottom, to_top)
    where in_bottom tests a coordinate along the axis and to_top maps a point
    of the bottom copy onto the top copy, or None for a board drawn once."""
    points = board["outline_points"]
    if not points:
        return None
    box = bbox(points)
    for axis in (0, 1):
        split = (box[axis] + box[axis + 2]) / 2
        if any((seg[axis] - split) * (seg[axis + 2] - split) < 0 for seg in board["outline"]):
            continue
        # Bottom-layer pins mark the bottom copy. Without them the top side is
        # the left copy when the copies sit side by side and the upper copy
        # when they are stacked.
        pins = [pin for part in board["parts"] for pin in part["pins"]]
        labelled = [pin["xy"[axis]] >= split for pin in pins if pin["layer"] == BOTTOM_LAYER]
        if len(labelled) > 0.1 * len(pins):
            bottom_is_high = 2 * sum(labelled) > len(labelled)
        else:
            bottom_is_high = axis == 0
        halves = {True: [], False: []}
        for point in points:
            # A point on the split belongs to both copies.
            if abs(point[axis] - split) > MIRROR_TOLERANCE:
                halves[(point[axis] >= split) == bottom_is_high].append(point)
        if not halves[True] or not halves[False]:
            continue
        top, bottom = bbox(halves[False]), bbox(halves[True])
        if any(abs((top[i + 2] - top[i]) - (bottom[i + 2] - bottom[i])) > MIRROR_TOLERANCE for i in (0, 1)):
            continue
        flip_sum = top[axis] + bottom[axis + 2]
        shift = top[1 - axis] - bottom[1 - axis]

        def to_top(point, axis=axis, flip_sum=flip_sum, shift=shift):
            moved = [0, 0]
            moved[axis] = flip_sum - point[axis]
            moved[1 - axis] = point[1 - axis] + shift
            return tuple(moved)

        cells = set()
        for x, y in halves[False]:
            cx, cy = round(x / MIRROR_TOLERANCE), round(y / MIRROR_TOLERANCE)
            cells.update((cx + dx, cy + dy) for dx in (-1, 0, 1) for dy in (-1, 0, 1))
        matched = 0
        for point in halves[True]:
            x, y = to_top(point)
            matched += (round(x / MIRROR_TOLERANCE), round(y / MIRROR_TOLERANCE)) in cells
        if matched >= 0.9 * len(halves[True]):
            return axis, lambda value, split=split, high=bottom_is_high: (value >= split) == high, to_top
    return None


def assign_sides(board):
    """Sets part["side"], folding a mirrored bottom copy back under the top
    side so both sides share one outline. Returns the cutout edges of each side."""
    for part in board["parts"]:
        part["side"] = "T"
    mirror = find_mirror(board)
    if mirror is None:
        layers = {}
        for part in board["parts"]:
            if not part["pins"]:
                continue
            if all(pin["layer"] == BOTTOM_LAYER for pin in part["pins"]):
                part["side"] = "B"
            layers.setdefault(part["side"], []).extend((p["x"], p["y"]) for p in part["pins"])
        if len(layers) == 2:
            t, b = bbox(layers["T"]), bbox(layers["B"])
            # Bottom parts drawn beside the top ones without a mirrored outline cannot be folded.
            if any(t[i] >= b[i + 2] or b[i] >= t[i + 2] for i in (0, 1)):
                for part in board["parts"]:
                    part["side"] = "T"
        return [board["cutouts"]]

    axis, in_bottom, to_top = mirror
    board["outline"] = [
        seg for seg in board["outline"] if not in_bottom((seg[axis] + seg[axis + 2]) / 2)
    ]
    for pad in board["test_pads"]:
        if in_bottom(pad["xy"[axis]]):
            pad["x"], pad["y"] = to_top((pad["x"], pad["y"]))
            pad["side"] = "B"
    for part in board["parts"]:
        if not part["pins"]:
            continue
        if not in_bottom(sum(pin["xy"[axis]] for pin in part["pins"]) / len(part["pins"])):
            continue
        part["side"] = "B"
        part["lines"] = [to_top(line[:2]) + to_top(line[2:]) for line in part["lines"]]
        for pin in part["pins"]:
            pin["x"], pin["y"] = to_top((pin["x"], pin["y"]))
            pin["mirror"] = axis
    top, bottom = [], []
    for edge in board["cutouts"]:
        if in_bottom((edge[0][axis] + edge[-1][axis + 2]) / 2):
            bottom.append([to_top(seg[:2]) + to_top(seg[2:]) for seg in edge])
        else:
            top.append(edge)
    return [top, bottom]


def closed_shapes(edges):
    """Groups edges that touch into shapes, without the edges that lead nowhere.
    An edge is a list of segments in drawing order."""
    corners, grid, unique = [], {}, {}

    def corner(point):
        x, y = (int(v // CORNER_TOLERANCE) for v in point)
        near = [
            index
            for dx in (-1, 0, 1)
            for dy in (-1, 0, 1)
            for index in grid.get((x + dx, y + dy), [])
        ]
        nearest = min(near, key=lambda index: math.dist(corners[index], point), default=None)
        if nearest is not None and math.dist(corners[nearest], point) <= CORNER_TOLERANCE:
            return nearest
        corners.append(point)
        grid.setdefault((x, y), []).append(len(corners) - 1)
        return len(corners) - 1

    for edge in edges:
        ends = corner(edge[0][:2]), corner(edge[-1][2:])
        if ends[0] == ends[1] and len(edge) == 1:
            continue
        # Lines drawn twice would look like a closed shape.
        middle = edge[len(edge) // 2][:2] if len(edge) > 1 else None
        unique.setdefault((min(ends), max(ends), middle and corner(middle)), (ends, edge))
    edges = list(unique.values())

    uses = Counter(index for ends, _ in edges for index in ends)
    loose = [index for index in uses if uses[index] == 1]
    gaps = sorted(
        (math.dist(corners[a], corners[b]), a, b) for n, a in enumerate(loose) for b in loose[n + 1 :]
    )
    joined = {(min(ends), max(ends)) for ends, _ in edges}
    for gap, a, b in gaps:
        if gap > MAX_GAP:
            break
        # Two ends of one short edge are not a gap.
        if (min(a, b), max(a, b)) in joined:
            continue
        if uses[a] == uses[b] == 1:
            edges.append(((a, b), [(*corners[a], *corners[b])]))
            uses.update((a, b))
    while any(uses[index] == 1 for ends, _ in edges for index in ends):
        for ends, _ in [edge for edge in edges if 1 in (uses[edge[0][0]], uses[edge[0][1]])]:
            uses.subtract(ends)
        edges = [edge for edge in edges if all(uses[index] > 0 for index in edge[0])]

    shapes = []
    for ends, edge in edges:
        touching = [shape for shape in shapes if shape[0] & set(ends)]
        shapes = [shape for shape in shapes if not shape[0] & set(ends)]
        nodes = set(ends).union(*(shape[0] for shape in touching))
        shapes.append((nodes, sum((shape[1] for shape in touching), []) + list(edge)))
    return [segments for _, segments in shapes]


def encloses(segments, x, y):
    """Corners that do not quite meet let the test fail at their exact height,
    so the heights next to it vote too."""
    votes = 0
    for shift in (0, 1.3 * UNIT, -1.7 * UNIT):
        at = y + shift
        votes += sum(
            (y1 > at) != (y2 > at) and x < (x2 - x1) * (at - y1) / (y2 - y1) + x1
            for x1, y1, x2, y2 in segments
        ) % 2
    return votes >= 2


def add_cutouts(board, sides):
    """Adds the closed cutouts to the outline. A few files mark real board area on
    that layer, so a shape full of pins is left out."""
    if not board["outline"]:
        return
    around = bbox([seg[i : i + 2] for seg in board["outline"] for i in (0, 2)])
    pins = [(pin["x"], pin["y"]) for part in board["parts"] for pin in part["pins"]]
    pins += [(pad["x"], pad["y"]) for pad in board["test_pads"]]
    taken = []
    for edges in sides:
        for shape in closed_shapes(edges):
            x1, y1, x2, y2 = bbox([seg[i : i + 2] for seg in shape for i in (0, 2)])
            if min(x2 - x1, y2 - y1) < MIN_CUTOUT:
                continue
            if x1 < around[0] or y1 < around[1] or x2 > around[2] or y2 > around[3]:
                continue
            # The other side of the board draws the same cutout again.
            if any(encloses(other, *seg[:2]) for other in taken for seg in shape) or any(
                encloses(shape, *other[0][:2]) for other in taken
            ):
                continue
            inside = sum(x1 < x < x2 and y1 < y < y2 and encloses(shape, x, y) for x, y in pins)
            if inside <= (x2 - x1) * (y2 - y1) / AREA_PER_STRAY_PIN:
                taken.append(shape)
    for shape in taken:
        board["outline"] += shape


def chain_outline(lines):
    """Order unordered outline segments into a polygon by walking nearest endpoints."""
    remaining = [((l[0], l[1]), (l[2], l[3])) for l in lines]
    start, end = remaining.pop(0)
    points = [start, end]
    while remaining:
        best = min(remaining, key=lambda seg: min(math.dist(end, seg[0]), math.dist(end, seg[1])))
        remaining.remove(best)
        a, b = best
        if math.dist(end, b) < math.dist(end, a):
            a, b = b, a
        if math.dist(end, a) > UNIT / 2:
            points.append(a)
        points.append(b)
        end = b
    if math.dist(points[0], points[-1]) <= UNIT / 2:
        points.pop()
    return points


def pin_half_size(pin):
    """Half extents along x and y before rotation: the first stored size is the x extent."""
    return (pin["height"] or UNIT) / 2, (pin["width"] or UNIT) / 2


def part_outline(part):
    if part["lines"]:
        return chain_outline(part["lines"])
    corners = []
    for pin in part["pins"]:
        r = max(pin_half_size(pin))
        corners += [(pin["x"] - r, pin["y"] - r), (pin["x"] + r, pin["y"] + r)]
    x1, y1, x2, y2 = bbox(corners)
    return [(x1, y1), (x2, y1), (x2, y2), (x1, y2)]


def pin_outline(pin):
    """Pad rectangle relative to the pin origin, None for round or square pads."""
    hw, hh = pin_half_size(pin)
    if hw == hh:
        return None
    angle = math.radians(pin["rotation"] / UNIT)
    cos, sin = math.cos(angle), math.sin(angle)
    points = []
    for x, y in ((-hw, -hh), (hw, -hh), (hw, hh), (-hw, hh)):
        point = [x * cos - y * sin, x * sin + y * cos]
        if "mirror" in pin:
            point[pin["mirror"]] *= -1
        points.append(tuple(point))
    return points


def num(value):
    return f"{value / UNIT:.4f}".rstrip("0").rstrip(".")


def coords(points, origin=(0, 0)):
    return " ".join(num(v - o) for point in points for v, o in zip(point, origin))


def token(value, fallback):
    return "_".join(str(value).split()) or fallback


def net_name(nets, index):
    name = token(nets.get(index, ""), "UNCONNECTED")
    return "UNCONNECTED" if name == "NC" else name


def load_readings(file_name, data, board):
    """Diode readings and voltages from the post-v6 metadata, keyed like obdata.py."""
    merged = {"parts": {}}
    for part in board["parts"]:
        pins = merged["parts"].setdefault(part["name"], {"pins": {}})["pins"]
        for pin in part["pins"]:
            entry = {"net_index": pin["net"], "net_name": board["nets"].get(pin["net"], "")}
            if pin["diode"]:
                entry["diode_reading"] = pin["diode"]
            pins[pin["name"]] = entry
    if V6_MARKER in data:
        try:
            sections, headers = obdata.extract_post_v6_data(bytes(data))
            post_v6 = obdata.combine_data(file_name, sections, headers)
            obdata.combine_post_v6_and_part_data(file_name, post_v6, merged)
        except (obdata.ObdataError, ValueError, LookupError, TypeError, struct.error) as error:
            print(f"warning: skipping post-v6 metadata: {error}", file=sys.stderr)
    # Readings are keyed by part name, so parts sharing a name cannot be told
    # apart and keep only the reading stored on the pin itself.
    names = Counter(part["name"] for part in board["parts"])
    return {name: part for name, part in merged["parts"].items() if names[name] == 1}


def pin_comment(reading):
    parts = [str(reading.get("diode_reading", "")).strip()]
    if reading.get("voltage"):
        parts.append(f"{obdata.normalize_voltage(reading['voltage'])}V")
    return token(" ".join(parts), "")


def board_to_bvr(board, readings):
    points = [(p["x"], p["y"]) for part in board["parts"] for p in part["pins"]]
    points += [(pad["x"], pad["y"]) for pad in board["test_pads"]]
    points += [seg[i : i + 2] for seg in board["outline"] for i in (0, 2)]
    zero = bbox(points)[:2] if points else (0, 0)

    out = ["BVRAW_FORMAT_3", ""]

    def emit_pin(part_name, number, name, side, xy, radius, net, mount, comment, outline):
        out.append(f"    PIN_ID {part_name}-{number}")
        out.append(f"        PIN_NUMBER {number}")
        out.append(f"        PIN_NAME {name}")
        out.append(f"        PIN_SIDE {side}")
        out.append(f"        PIN_ORIGIN {coords([xy], zero)}")
        out.append(f"        PIN_RADIUS {num(radius)}")
        out.append(f"        PIN_NET {net}")
        out.append(f"        PIN_TYPE {mount}")
        out.append(f"        PIN_COMMENT {comment}".rstrip())
        if outline:
            out.append(f"        PIN_OUTLINE_RELATIVE {coords(outline)}")
        out.append("    PIN_END")

    for part in board["parts"]:
        if not part["pins"]:
            continue
        name = token(part["name"], token(part["package"], "?"))
        outline = part_outline(part)
        x1, y1, x2, y2 = bbox(outline)
        origin = ((x1 + x2) / 2, (y1 + y2) / 2)
        through = any(pin["layer"] == THROUGH_LAYER for pin in part["pins"])
        out.append(f"PART_NAME {name}")
        out.append(f"    PART_SIDE {part['side']}")
        out.append(f"    PART_ORIGIN {coords([origin], zero)}")
        out.append(f"    PART_MOUNT {'TH' if through else 'SMD'}")
        out.append(f"    PART_OUTLINE_RELATIVE {coords(outline, origin)}")
        part_readings = readings.get(part["name"], {}).get("pins", {})
        for number, pin in enumerate(part["pins"], start=1):
            side = pin_side(pin, part["side"])
            emit_pin(
                name,
                number,
                token(pin["name"], str(number)),
                side,
                (pin["x"], pin["y"]),
                min(pin_half_size(pin)),
                net_name(board["nets"], pin["net"]),
                "TH" if side == "O" else "SMD",
                pin_comment(part_readings.get(pin["name"], {"diode_reading": pin["diode"]})),
                pin_outline(pin),
            )
        out.append("PART_END")
        out.append("")

    # Test pads belong to the "..." dummy part, the boardview convention for pads without a component.
    for number, pad in enumerate(board["test_pads"], start=1):
        xy = (pad["x"], pad["y"])
        radius = (min(pad["width"], pad["height"]) or pad["drill"] or UNIT) / 2
        out.append("PART_NAME ...")
        side = pad.get("side", "T")
        out.append(f"    PART_SIDE {side}")
        out.append(f"    PART_ORIGIN {coords([xy], zero)}")
        out.append("    PART_MOUNT SMD")
        emit_pin("...", number, token(pad["name"], str(number)), side, xy, radius,
                 net_name(board["nets"], pad["net"]), "SMD", "", None)
        out.append("PART_END")
        out.append("")

    if board["outline"]:
        segments = [seg[i : i + 2] for seg in board["outline"] for i in (0, 2)]
        out.append(f"OUTLINE_SEGMENTED {coords(segments, zero)}")
        out.append("")
    return "\n".join(out)


def convert(input_path, output_path):
    with open(input_path, "rb") as f:
        board, data = parse_board(f.read())
    if not board["parts"] and not board["outline"]:
        raise ValueError(f"no parts or outline found in {input_path}")
    readings = load_readings(os.path.basename(input_path), data, board)
    add_cutouts(board, assign_sides(board))
    with open(output_path, "w", encoding="utf-8") as f:
        f.write(board_to_bvr(board, readings))
    pins = sum(len(part["pins"]) for part in board["parts"])
    print(f"{output_path}: {len(board['parts'])} parts, {pins} pins, "
          f"{len(board['test_pads'])} test pads, {len(board['outline'])} outline segments")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Convert an XZZPCB .pcb file into a BVR3 .bvr file.")
    parser.add_argument("input", help="XZZPCB .pcb file")
    parser.add_argument("output", nargs="?", help="output path, defaults to the input with a .bvr extension")
    args = parser.parse_args()
    try:
        convert(args.input, args.output or os.path.splitext(args.input)[0] + ".bvr")
    except (struct.error, IndexError, ValueError) as error:
        sys.exit(f"error: {args.input} is not a readable XZZPCB file: {error}")
