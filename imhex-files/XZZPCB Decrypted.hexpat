#pragma pattern_limit 6000000
#pragma array_limit 1000000

#include <std/mem.pat>
#include <std/string.pat>

/*!
    XZZPCB decoder for de-xored files with decrypted part blocks
    ============================================================

    Same as XZZPCB.hexpat, with the 0x07 part blocks decoded. Use XZZPCB.hexpat
    when the part blocks are still DES encrypted.

    File layout:
        0x00   file_header_s      signature
        0x20   board_header_s     where the parts of the board start
               main data blocks   stream of type-tagged blocks
               images_block       image references (block may be empty)
               net_block          net names
               v6_metadata_s      "v6v6555v6v6" marker + "===" sections
                                  (voltage, resistance, signal, RFFE,
                                  PCB additional, schematic path); only in
                                  files that carry trailing metadata

    The main data usually starts at 0x40, right after the board header. When it
    does not, an older revision of the same board (header, blocks, images and
    nets) sits at 0x40 in front of it.

    Each main data block is tagged by a leading u8 type byte:
        0x01  Arcs
        0x02  Vias
        0x03  Filled rectangles
        0x04  Not seen (no handling)
        0x05  Line segments
        0x06  Text
        0x07  Parts & pads
        0x08  Not seen (no handling)
        0x09  Test pads / drill holes

    Coordinates and sizes are in 1/10000 mil, angles in 1/10000 degree.

    The object model and the `layer` values follow Protel PCB:
        1..16   Trace layers (1 is the top, 16 the bottom, inner ones in order)
        17      Top silkscreen
        18      Bottom silkscreen
        28      Board edges
        30      Openings inside the board, such as the one for the cameras. In a
                few files these shapes mark other areas and have parts inside
        34      All layers (through-hole pads)
    The rest are rare. By Protel's numbering, not confirmed by the files, they
    are 19/20 paste, 21/22 solder mask, 23..26 planes, 27 drill guide, 29, 31
    and 32 mechanical and 33 drill drawing, top before bottom.

    Files that are not de-xored carry a non-zero byte at 0x10
*/

// ---------------------------------------------------------------------------
// De-xor guard: a de-xored file has 0x00 at offset 0x10. If it doesn't, we
// can't parse it - print the size the data processor needs and stop.
// ---------------------------------------------------------------------------
if (std::mem::read_unsigned(0x10, 1) != 0x00) {
    std::print("Not de-xored!");
    u32 xored_data_length = std::mem::find_sequence(0, 0x76, 0x36, 0x76, 0x36, 0x35, 0x35, 0x35, 0x76, 0x36, 0x76, 0x36);
    if (xored_data_length == 0xFFFFFFFF) { // marker sequence not found
        xored_data_length = std::mem::size();
    }
    std::print("In data processor import the .hexnode and use {} as the size interger", xored_data_length);
    return;
};

u128 main_data_end; // Scratch: end offset of the main data blocks
u128 end_pos; // Scratch: end offset of the image & net blocks

// ---------------------------------------------------------------------------
// Header
// ---------------------------------------------------------------------------
struct file_header_s {
    char filetype_signature[11];
    padding[21]; // Always 0
};

// Offsets are relative to the start of this header.
struct board_header_s {
    u32 main_data_start; // 0x20 unless an older revision follows this header
    u32 image_block_start;
    u32 net_block_start;
    padding[20]; // Always 0
};

// ---------------------------------------------------------------------------
// Main data block types
// ---------------------------------------------------------------------------

// 0x01 - Arcs
struct arc_s {
    u8 type_identifier_01;
    u32 block_size; // non-inclusive of type+size
    u32 layer;
    s32 centre_x;
    s32 centre_y;
    s32 r;
    s32 angle_start;
    s32 angle_end;
    s32 scale;
    u32 net_index; // Only meaningful on trace layers
};

// 0x02 - Vias
struct via_s {
    u8 type_identifier_02;
    u32 block_size_type_02; // non-inclusive of type+size
    s32 x;
    s32 y;
    s32 outer_diameter;
    s32 inner_diameter; // The hole
    u32 layer_a_index;
    u32 layer_b_index;
    u32 net_index;
    // Older files have 28 byte vias that end here
    if (block_size_type_02 > 28) {
        u32 via_text_length;
        char via_text[via_text_length]; // Only seen empty or "0"
    }
};

// 0x03 - Filled rectangles
struct rectangle_s {
    u8 type_identifier_03;
    u32 block_size; // non-inclusive of type+size
    u32 layer;
    s32 centre_x;
    s32 centre_y;
    s32 bl_corner_x; // Bottom left, before rotation
    s32 bl_corner_y;
    s32 tr_corner_x; // Top right, before rotation
    s32 tr_corner_y;
    u32 rotation;
    u32 net_index;
};

// 0x04 - Not seen; no known layout beyond the type byte
struct unhandled_04_s {
    u8 type_identifier_04;
};

// 0x05 - Line segments
struct segment_s {
    u8 type_identifier_05;
    u32 block_size; // non-inclusive of type+size
    u32 layer;
    s32 x1;
    s32 y1;
    s32 x2;
    s32 y2;
    s32 scale;
    u32 trace_net_index; // Only meaningful on trace layers
};

// 0x06 - Text
struct text_s {
    u8 type_identifier_06;
    u32 block_size; // non-inclusive of type+size
    u32 layer;
    s32 x;
    s32 y;
    u32 height;
    u32 stroke_width;
    u32 rotation;
    u8 font; // Probably: mostly 1, 2 or 3 and the same for a whole board
    bool mirrored; // Set on text on the bottom side
    u32 text_length;
    char text[text_length];
};

// 0x08 - Not seen; no known layout beyond the type byte
struct unhandled_08_s {
    u8 type_identifier_08;
};

// 0x09 - Test pads / drill holes, and the pins inside parts
enum pad_shape_e : u8 {
    None = 0,
    Circular = 1,
    Rectangular = 2,
    Octagonal = 3
};

struct pad_outline_s {
    u32 size_x;
    u32 size_y;
    pad_shape_e shape;
};

struct pad_s {
    u8 type_identifier_09;
    u32 block_size; // non-inclusive of type+size
    u32 layer; // 34 for through-hole
    s32 x;
    s32 y;
    u32 hole_size_x; // 0 if there is no hole
    u32 rotation;
    u32 name_length;
    char name[name_length];
    pad_outline_s top;
    pad_outline_s inner;
    pad_outline_s bottom;
    u32 hole_size_y; // Mostly left at 0, which means a round hole
    padding[1]; // Always 0
    u32 net_index;
    // The reading is absent, length field included, when the net index ends the
    // block. Reading a length anyway picks up the next block's header.
    if (block_size > 60 + name_length) {
        u32 reading_length;
        u32 reading_space = block_size - 60 - 4 - name_length [[hidden]];
        // One known file has a garbage length here
        if (reading_length <= reading_space) {
            char reading[reading_length];
            padding[reading_space - reading_length]; // Always 0
        } else {
            std::warning(std::format("Reading length {} does not fit its pad at 0x{:X}", reading_length, $ - 4));
            u8 unparsed[reading_space];
        }
    }
};

// 0x07 - Parts & pads. Sub-blocks reuse the types of the main stream.
u128 part_end; // Scratch: end offset of the part contents being parsed

// Labels come first: the part's name, then its comment (usually its value).
struct part_sub_block_s {
    if ($[$] == 0x01) {
        arc_s ARC;
    } else if ($[$] == 0x05) {
        segment_s SEGMENT;
    } else if ($[$] == 0x06) {
        text_s LABEL;
    } else if ($[$] == 0x09) {
        pad_s PIN;
    } else {
        std::warning(std::format("Unknown part sub-block 0x{:02X} at 0x{:X}", $[$], $));
        u8 unparsed[part_end - $];
    }
} [[inline]];

bool encrypted_part_seen = false;

struct part_s {
    u8 type_identifier_07;
    u32 block_size; // non-inclusive of type+size, includes the DES padding
    u128 block_end = $ + block_size [[hidden]];
    if (std::mem::read_unsigned($, 4) + 4 > block_size) {
        if (!encrypted_part_seen) {
            encrypted_part_seen = true; // Warn once, not once per part
            std::warning("Part blocks are still encrypted, decrypt the file to see their contents");
        }
        u8 encrypted_data[block_size];
    } else {
        u32 part_size; // non-inclusive of itself and the DES padding
        part_end = $ + part_size;
        u32 layer; // 1 = top, 16 = bottom
        s32 x;
        s32 y;
        u32 rotation;
        bool show_name; // Probably, from Protel's field order
        bool show_comment; // Probably, from Protel's field order
        u32 footprint_length;
        char footprint[footprint_length];
        part_sub_block_s sub_blocks[while($ < part_end)];
        padding[block_end - $];
    }
};

// One entry in the main data block stream. Dispatches on the leading type byte;
// breaks out of the array when an unknown tag shows.
struct main_block_s {
    if (std::mem::read_unsigned($, 4) == 0) {
        padding[4]; // Not seen, skipped in case a file pads between blocks
    } else if ($[$] == 0x01) {
        arc_s ARC;
    } else if ($[$] == 0x02) {
        via_s VIA;
    } else if ($[$] == 0x03) {
        rectangle_s RECTANGLE;
    } else if ($[$] == 0x04) {
        unhandled_04_s type04;
        std::error("Block type 0x04 found, no handling for this");
    } else if ($[$] == 0x05) {
        segment_s SEGMENT;
    } else if ($[$] == 0x06) {
        text_s TEXT;
    } else if ($[$] == 0x07) {
        part_s PART;
    } else if ($[$] == 0x08) {
        unhandled_08_s type08;
        std::error("Block type 0x08 found, no handling for this");
    } else if ($[$] == 0x09) {
        pad_s TEST_PAD;
    } else {
        break;
    }
};

// ---------------------------------------------------------------------------
// Images
// ---------------------------------------------------------------------------
struct single_image {
    u8 type; // Always 0x0A
    u8 index; // One more than the previous image; the first is usually 1
    padding[1]; // Always 0
    s32 x;
    s32 y;
    u32 name_length;
    char name[name_length]; // Path on the author's machine (GB2312)
};

struct images_block {
    u32 block_size;
    end_pos = $ + block_size;
    single_image image[while($ < end_pos)];
};

// ---------------------------------------------------------------------------
// Nets
// ---------------------------------------------------------------------------
struct single_net {
    u32 size; // inclusive
    u32 index; // incrementing from 1
    char name[size - 8];
};

struct net_block {
    u32 block_size;
    end_pos = $ + block_size;
    single_net net[while($ != end_pos)];
};

// ===========================================================================
// Trailing "v6v6555v6v6" metadata sections
//
// After the nets block, de-xored files may carry a "v6v6555v6v6" marker followed
// by back-to-back sections of the form
//     "===" <header> <CR, LF or CRLF> <body>
// A body runs to the next "===" or EOF. Labels and record fields match obdata.py.
// This block is identical in XZZPCB.hexpat, XZZPCB Decrypted.hexpat and
// XZZPCB_v6_sections.hexpat: edit all three together.
// ===========================================================================

// End offset (exclusive) of the section body being parsed. Set by v6_section_s;
// the line structs read it so they never run into the next "===".
u128 v6_body_end;

// Offset of the next "===" at or after `pos`, or the file size if none remain.
fn v6_next_sep(u128 pos) {
    u128 total = std::mem::size();
    if (pos >= total)
        return total;
    s128 hit = std::mem::find_sequence_in_range(0, pos, total, 0x3D, 0x3D, 0x3D);
    if (hit < 0)
        return total;
    return u128(hit);
};

// Offset of the first `value` byte in [start, to), or `to` if there is none.
fn v6_find(u128 start, u128 to, u8 value) {
    if (start >= to)
        return to;
    s128 hit = std::mem::find_sequence_in_range(0, start, to, value);
    if (hit < 0)
        return to;
    return u128(hit);
};

fn v6_is_space(u128 pos) {
    u8 value = std::mem::read_unsigned(pos, 1);
    return value == 0x20 || (value >= 0x09 && value <= 0x0D);
};

fn v6_skip_space(u128 start, u128 to) {
    u128 pos = start;
    while (pos < to && v6_is_space(pos))
        pos = pos + 1;
    return pos;
};

fn v6_find_space(u128 start, u128 to) {
    u128 pos = start;
    while (pos < to && !v6_is_space(pos))
        pos = pos + 1;
    return pos;
};

// `to` moved back over any trailing whitespace.
fn v6_trim_end(u128 start, u128 to) {
    u128 pos = to;
    while (pos > start && v6_is_space(pos - 1))
        pos = pos - 1;
    return pos;
};

// End of the line's text. Lines split on LF only, so the CR of a CRLF counts as
// trailing whitespace.
fn v6_text_end(u128 pos) {
    return v6_trim_end(pos, v6_find(pos, v6_body_end, 0x0A));
};

// Section label, from the exact header bytes (GB2312 / ASCII). These are the
// sub_header_types of obdata.py.
fn v6_section_kind(u128 addr, u128 length) {
    if (length == 0) return "Part data";
    str header = std::mem::read_string(addr, length);
    if (header == "PCB\xB8\xBD\xBC\xD3") return "PCB Attachment";
    if (header == "\xD0\xC5\xBA\xC5") return "Signal";
    if (header == "\xD0\xC5\xBA\xC5   ") return "Signal";
    if (header == "RFFE") return "RFFE";
    if (header == "\xD7\xE8\xD6\xB5") return "Resistance";
    if (header == "\xB5\xE7\xD1\xB9") return "Voltage";
    if (header == "\xD7\xE8\xD6\xB5\xCD\xBC") return "Resistance diagram";
    if (header == "\xD4\xAD\xC0\xED\xCD\xBC") return "Schematic";
    if (header == "\xD7\xE8\xD6\xB5\xB1\xED") return "Resistance table";
    return "Unknown section";
};

// True for "key=value" with both sides present. `single` also rejects a second
// '=', which only Signal values may contain.
fn v6_is_pair(u128 start, u128 to, bool single) {
    u128 equals = v6_find(start, to, 0x3D);
    if (equals == start || equals + 1 >= to)
        return false;
    return !single || v6_find(equals + 1, to, 0x3D) == to;
};

// True for "=reading=part(pin)"; the reading may be empty.
fn v6_is_pin_reading(u128 start, u128 to) {
    if (std::mem::read_unsigned(start, 1) != 0x3D)
        return false;
    u128 equals = v6_find(start + 1, to, 0x3D);
    u128 open = v6_find(equals + 1, to, 0x28);
    u128 close = v6_find(open + 1, to, 0x29);
    return open > equals + 1 && close > open + 1 && close < to
        && v6_find(equals + 1, open, 0x3D) == open;
};

// Line breaks, blank lines and indentation between two records.
struct v6_gap_s {
    u8 whitespace[v6_skip_space($, v6_body_end) - $] [[hidden]];
} [[hidden]];

// Every line struct keeps a line obdata.py would drop as `unparsed`.

struct v6_voltage_line_s {
    u128 text_end = v6_text_end($) [[hidden]];
    if (v6_is_pair($, text_end, true)) {
        char net[v6_find($, text_end, 0x3D) - $];
        padding[1]; // '='
        char voltage[text_end - $];
    } else {
        char unparsed[text_end - $];
    }
    v6_gap_s gap;
};

struct v6_resistance_diagram_line_s {
    u128 text_end = v6_text_end($) [[hidden]];
    if (v6_is_pair($, text_end, true)) {
        char net[v6_find($, text_end, 0x3D) - $];
        padding[1]; // '='
        char reading[text_end - $];
    } else {
        char unparsed[text_end - $];
    }
    v6_gap_s gap;
};

struct v6_signal_line_s {
    u128 text_end = v6_text_end($) [[hidden]];
    if (v6_is_pair($, text_end, false)) {
        char signal[v6_find($, text_end, 0x3D) - $];
        padding[1]; // '='
        char description[text_end - $];
    } else {
        char unparsed[text_end - $];
    }
    v6_gap_s gap;
};

// Either "=reading=part(pin)" or "net=reading".
struct v6_resistance_line_s {
    u128 text_end = v6_text_end($) [[hidden]];
    if (v6_is_pin_reading($, text_end)) {
        padding[1]; // '='
        char reading[v6_find($, text_end, 0x3D) - $];
        padding[1]; // '='
        char part[v6_find($, text_end, 0x28) - $];
        padding[1]; // '('
        char pin[v6_find($, text_end, 0x29) - $];
        padding[1]; // ')'
        u8 trailing[text_end - $] [[hidden]];
    } else if (v6_is_pair($, text_end, true)) {
        char net[v6_find($, text_end, 0x3D) - $];
        padding[1]; // '='
        char reading[text_end - $];
    } else {
        char unparsed[text_end - $];
    }
    v6_gap_s gap;
};

// "part_name line_description part_pad_size"; the last field runs to the end of
// the line and may contain spaces.
struct v6_part_data_line_s {
    u128 text_end = v6_text_end($) [[hidden]];
    u128 name_end = v6_find_space($, text_end) [[hidden]];
    u128 description_start = v6_skip_space(name_end, text_end) [[hidden]];
    u128 description_end = v6_find_space(description_start, text_end) [[hidden]];
    if (description_end < text_end) {
        char part_name[name_end - $];
        padding[description_start - $];
        char line_description[description_end - $];
        padding[v6_skip_space($, text_end) - $];
        char part_pad_size[text_end - $];
    } else {
        char unparsed[text_end - $];
    }
    v6_gap_s gap;
};

// One "===<header><line end><body>" section, named after its kind.
struct v6_section_s {
    char separator[3] [[hidden]];
    v6_body_end = v6_next_sep($);
    u128 line_end = v6_find($, v6_body_end, 0x0A) [[hidden]];
    u128 header_end = v6_find($, line_end, 0x0D) [[hidden]];
    str kind = v6_section_kind($, header_end - $);
    char header[header_end - $];
    v6_gap_s header_gap;
    if ($ < v6_body_end) {
        if (kind == "Voltage") {
            v6_voltage_line_s lines[while($ < v6_body_end)];
        } else if (kind == "Resistance" || kind == "Resistance table") {
            v6_resistance_line_s lines[while($ < v6_body_end)];
        } else if (kind == "Resistance diagram") {
            v6_resistance_diagram_line_s lines[while($ < v6_body_end)];
        } else if (kind == "Signal") {
            v6_signal_line_s lines[while($ < v6_body_end)];
        } else if (kind == "Part data") {
            v6_part_data_line_s lines[while($ < v6_body_end)];
        } else if (kind == "Schematic") {
            char path[v6_trim_end($, v6_body_end) - $];
            v6_gap_s gap;
        } else if (kind == "PCB Attachment" || kind == "RFFE") {
            char json[v6_trim_end($, v6_body_end) - $];
            v6_gap_s gap;
        } else {
            char body[v6_body_end - $];
        }
    }
} [[name(kind)]];

// The marker and every section up to the end of the file. The marker is absent
// from extracted section fragments.
struct v6_metadata_s {
    if (std::mem::size() - $ >= 11 && std::mem::read_string($, 11) == "v6v6555v6v6") {
        char marker[11];
    }
    v6_body_end = v6_next_sep($);
    v6_gap_s marker_gap;
    if ($ < v6_body_end) {
        char unsectioned[v6_body_end - $]; // Text with no "===" header in front of it
    }
    v6_section_s sections[while(!std::mem::eof())];
};

// The board that sits between the header and the main data of the current one.
struct older_revision_s {
    board_header_s header;
    u32 main_data_blocks_size;
    main_data_end = $ + main_data_blocks_size;
    main_block_s main_data_block[while($ < main_data_end)];
    images_block images;
    net_block nets;
};

// ---------------------------------------------------------------------------
// Placements
// ---------------------------------------------------------------------------
file_header_s file_header @ 0x00;
board_header_s header @ 0x20;
// An array because a variable placed inside a top level `if` is not shown.
older_revision_s older_revision[header.main_data_start == 0x20 ? 0 : 1] @ 0x40;

u32 main_data_blocks_size @ 0x20 + header.main_data_start;
main_data_end = 0x20 + header.main_data_start + 4 + main_data_blocks_size;
main_block_s main_data_block[while($ < main_data_end)] @ 0x20 + header.main_data_start + 4;
images_block images @ 0x20 + header.image_block_start;
net_block nets @ 0x20 + header.net_block_start;

// Trailing metadata sections. The nets end at EOF when there are none.
v6_metadata_s v6meta @ addressof(nets) + sizeof(nets);
