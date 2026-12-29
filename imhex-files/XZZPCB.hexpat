#pragma pattern_limit 6000000

#include <std/mem.pat>
#include <std/string.pat>

/*!
    XZZPCB decoder
    ==============

    File layout:
        0x00   file_header_s      fixed header
        0x44   main data blocks   stream of type-tagged blocks, ending at
                                   0x44 + main_data_blocks_size
               images_block       image references (block may be empty)
               net_block          net names
               v6_metadata_s      "v6v6555v6v6" marker + "===" sections
                                  (voltage, resistance, signal, RFFE,
                                  PCB additional, schematic path); only in
                                  files that carry trailing metadata

    Each main data block is tagged by a leading u8 type byte:
        0x01  Arcs
        0x02  Vias
        0x03  Seen, purpose unknown
        0x04  Not seen (no handling)
        0x05  Line segments
        0x06  Text
        0x07  Parts & pads
        0x08  Not seen (no handling)
        0x09  Test pads / drill holes
    Runs of 0x00 bytes between blocks are padding.

    The `layer` field carried by several block types:
        1..16   Trace layers (used in order, the last is always 16, e.g. 1,2,3,4,16)
        17      Silkscreen
        18..27  Unknown
        28      Board edges

    Encrypted (not de-xored) files carry a non-zero byte at 0x10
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

u32 end_pos; // Scratch: end offset of the image & net blocks

// ---------------------------------------------------------------------------
// Header
// ---------------------------------------------------------------------------
struct file_header_s {
    char filetype_signature[11];
    padding[21];
    u32 header_addresses_size;
    u32 image_block_start; // Relative to 0x20
    u32 net_block_start;   // Relative to 0x20
    padding[20];
    u32 main_data_blocks_size;
};

// Size of the main data block stream (also mirrored inside the header). Placed
// on its own so main_block_s can read it as the stream's end bound.
u32 main_data_blocks_size @ 0x40;

// ---------------------------------------------------------------------------
// Main data block types
// ---------------------------------------------------------------------------

// 0x01 - Arcs
struct arc_s {
    u8 type_identifier_01;
    u32 block_size; // non-inclusive of type+size
    u32 layer;
    u32 x1;
    u32 y1;
    s32 r;
    s32 angle_start;
    s32 angle_end;
    s32 scale;
    s32 unknown_arc; // Havent seen not 0
};

// 0x02 - Vias
struct via_s {
    u8 type_identifier_02;
    u32 block_size_type_02; // non-inclusive of type+size
    s32 x;
    s32 y;
    s32 outer_radius;
    s32 inner_radius;
    u32 layer_a_index;
    u32 layer_b_index;
    u32 net_index;
    u32 via_text_length;
    char via_text[via_text_length];
};

// 0x03 - Seen but purpose unknown
struct unknown_03_s {
    u8 type_identifier_03;
    u32 block_size_type_03;
    u32 unknown; // Maybe net index? havent seen not 17
    u32 centre_x;
    u32 centre_y;
    u32 bl_corner_x; // Bottom left
    u32 bl_corner_y;
    u32 tr_corner_x; // Top right
    u32 tr_corner_y;
    u32 unknown2; // Havent seen not 0
    u32 unknown3; // Havent seen not 0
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
    u32 trace_net_index;
};

// 0x06 - Text
struct text_s {
    u8 type_identifier_06;
    u32 block_size; // non-inclusive of type+size
    u32 unknown_1;
    u32 pos_x;
    u32 pos_y;
    u32 text_size;
    u32 divider;
    u32 empty;
    u16 one;
    u32 text_length;
    char text[text_length];
};

// 0x07 - Parts & pads (opaque payload)
struct part_s {
    u8 type_identifier_07;
    u32 block_size;
    u8 data[block_size];
};

// 0x08 - Not seen; no known layout beyond the type byte
struct unhandled_08_s {
    u8 type_identifier_08;
};

// 0x09 - Test pad / drill hole
struct test_pad_s {
    u8 type_identifier_09;
    u32 block_size;
    u32 pad_number;
    u32 x_origin;
    u32 y_origin;
    u32 inner_diameter; // 0 if filled in
    u32 unknown1;
    u32 name_length;
    char name[name_length];
    u32 outer_width_1;
    u32 outer_height_1;
    u8 flag1;
    u32 outer_width_2;
    u32 outer_height_2;
    u8 flag2;
    u32 outer_width_3;
    u32 outer_height_3;
    u8 flag3;
    u32 unknown2;
    u8 flag4;
    u32 net_index;
    // The fixed portion of the block content is 60 + name_length bytes. A
    // reading section (length-prefixed string + padding) follows only when
    // block_size exceeds that; otherwise there is none. Guarding on
    // 60 + name_length (not a bare constant) keeps the padding non-negative -
    // some pads have block_size just over 61 with no reading (e.g. iPad Air3).
    if (block_size > 60 + name_length) {
        u32 reading_length;
        char reading[reading_length];
        padding[block_size - 60 - 4 - reading_length - name_length];
    }
};

// One entry in the main data block stream. Dispatches on the leading type byte;
// breaks out of the array once the stream is exhausted or an unknown tag shows.
struct main_block_s {
    if (std::mem::eof()) {
        break;
    }
    if ($ >= main_data_blocks_size + 0x44) { // Past the end of the main data blocks
        break;
    }

    if (std::mem::read_unsigned($, 4) == 0) {
        padding[4]; // Run of zero padding between blocks
    } else if ($[$] == 0x01) {
        arc_s ARC;
    } else if ($[$] == 0x02) {
        via_s VIA;
    } else if ($[$] == 0x03) {
        unknown_03_s type03; // Still unknown purpose
    } else if ($[$] == 0x04) {
        unhandled_04_s type04;
        std::error("Block type 0x04 found, no handling for this");
    } else if ($[$] == 0x05) {
        segment_s SEGMENT;
    } else if ($[$] == 0x06) {
        text_s TEXT;
    } else if ($[$] == 0x07) {
        part_s DATA;
    } else if ($[$] == 0x08) {
        unhandled_08_s type08;
        std::error("Block type 0x08 found, no handling for this");
    } else if ($[$] == 0x09) {
        test_pad_s TEST_PAD;
    } else {
        break;
    }
};

// ---------------------------------------------------------------------------
// Images
// ---------------------------------------------------------------------------
struct single_image {
    u8 type;
    u8 index; // incrementing from 0
    u8 flag;
    u32 size_x;
    u32 size_y;
    u32 name_length;
    char name[name_length];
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
// After the nets block, de-xored files may carry a metadata region: a
// "v6v6555v6v6" marker followed by back-to-back sections of the form
//     "===" <header> <term> <body>
// <header> is a GB2312 / ASCII tag; <term> is CR, LF or CRLF; and <body> runs
// to the next "===" (no body ever contains "===") or EOF. Section labels and
// record fields mirror the canonical Python parser XZZ-Downloader/xzz/obdata.py
// (sub_header_types + return_* functions); line bodies decode to records, JSON
// bodies (RFFE, PCB附加) stay raw. Unlike obdata (a dict that drops blank /
// non-matching lines), this tiles the bytes into an ordered record per line.
// This block is kept byte-for-byte identical to XZZPCB_v6_sections.hexpat - edit
// both together. See Section_Patterns/PATTERNS.md for the per-section schemas.
// ===========================================================================

// End offset (exclusive) of the section body currently being parsed. Set by
// v6_section_s just before it parses the body; read by the per-line structs so
// they never run past the body into the next "===".
u128 v6_body_end;

// Offset of the next "===" at or after `pos`, or the file size if none remain.
fn v6_next_sep(u128 pos) {
    u128 total = std::mem::size();
    if (pos >= total)
        return total;
    s128 hit = std::mem::find_sequence_in_range(0, pos, total, 0x3D, 0x3D, 0x3D);
    if (hit < 0 || u128(hit) > total)
        return total;
    return u128(hit);
};

// obdata.py section label, from the header bytes at `addr`. An empty header
// (the byte after "===" is already CR/LF) is obdata's "Part data".
fn v6_section_kind(u128 addr) {
    u8 lead = std::mem::read_unsigned(addr, 1);
    if (lead == 0x0A || lead == 0x0D) return "Part data";
    if (lead == 0x52) return "RFFE";
    if (lead == 0x50) return "PCB Attachment";
    if (lead == 0xB5) return "Voltage";
    if (lead == 0xD0) return "Signal";
    if (lead == 0xD4) return "Schematic";
    if (lead == 0xD7) {
        u8 tail = std::mem::read_unsigned(addr + 4, 1);
        if (tail == 0xCD) return "Resistance diagram";
        if (tail == 0xB1) return "Resistance table";
        return "Resistance";
    }
    return "unknown";
};

// Body decoder to use, from the header bytes at `addr`:
//   0 = opaque   (PCB Attachment / RFFE JSON, or unknown)
//   1 = voltage             key=value  -> {net, voltage}
//   2 = resistance / table  return_diode_readings -> {reading, net, pin} | {net, reading}
//   3 = schematic           single path string
//   4 = resistance diagram  key=value  -> {net, reading}
//   5 = signal              key=value (value may contain '=') -> {signal, description}
//   6 = part data           whitespace -> {part_name, line_description, part_pad_size}
fn v6_body_shape(u128 addr) {
    u8 lead = std::mem::read_unsigned(addr, 1);
    if (lead == 0x0A || lead == 0x0D) return 6;   // empty header -> Part data
    if (lead == 0xB5) return 1;                   // Voltage
    if (lead == 0xD0) return 5;                   // Signal
    if (lead == 0xD4) return 3;                   // Schematic
    if (lead == 0xD7) {
        u8 tail = std::mem::read_unsigned(addr + 4, 1);
        if (tail == 0xCD) return 4;               // Resistance diagram
        if (tail == 0xB1) return 2;               // Resistance table
        return 2;                                 // Resistance
    }
    return 0;                                     // RFFE / PCB Attachment / unknown
};

// The CR/LF run that ends a "===" header line, plus any blank lines right after
// it, so the first body record starts on real content (some bodies use "\n\n"
// between records; CR-only occurs on some PCB附加).
struct v6_line_end_s {
    u8 crlf[while(!std::mem::eof()
        && (std::mem::read_unsigned($, 1) == 0x0D
            || std::mem::read_unsigned($, 1) == 0x0A))] [[hidden]];
} [[hidden]];

// The CR/LF run that ends a body line, collapsing blank lines, without ever
// reading past v6_body_end (the last line of a body may have no terminator).
struct v6_eol_s {
    u8 crlf[while($ < v6_body_end
        && (std::mem::read_unsigned($, 1) == 0x0D
            || std::mem::read_unsigned($, 1) == 0x0A))] [[hidden]];
} [[hidden]];

// Voltage line: net=voltage (obdata return_voltage).
struct v6_voltage_line_s {
    char net[while($ < v6_body_end
        && std::mem::read_unsigned($, 1) != 0x3D
        && std::mem::read_unsigned($, 1) != 0x0D
        && std::mem::read_unsigned($, 1) != 0x0A)];
    if ($ < v6_body_end && std::mem::read_unsigned($, 1) == 0x3D) {
        padding[1]; // '='
        char voltage[while($ < v6_body_end
            && std::mem::read_unsigned($, 1) != 0x0D
            && std::mem::read_unsigned($, 1) != 0x0A)];
    }
    v6_eol_s eol;
};

// Resistance-diagram line: net=reading (obdata return_resistance_diagram).
struct v6_resistance_diagram_line_s {
    char net[while($ < v6_body_end
        && std::mem::read_unsigned($, 1) != 0x3D
        && std::mem::read_unsigned($, 1) != 0x0D
        && std::mem::read_unsigned($, 1) != 0x0A)];
    if ($ < v6_body_end && std::mem::read_unsigned($, 1) == 0x3D) {
        padding[1]; // '='
        char reading[while($ < v6_body_end
            && std::mem::read_unsigned($, 1) != 0x0D
            && std::mem::read_unsigned($, 1) != 0x0A)];
    }
    v6_eol_s eol;
};

// Signal line: signal=description, where description may itself contain '='
// (obdata return_signal captures everything after the first '=').
struct v6_signal_line_s {
    char signal[while($ < v6_body_end
        && std::mem::read_unsigned($, 1) != 0x3D
        && std::mem::read_unsigned($, 1) != 0x0D
        && std::mem::read_unsigned($, 1) != 0x0A)];
    if ($ < v6_body_end && std::mem::read_unsigned($, 1) == 0x3D) {
        padding[1]; // '='
        char description[while($ < v6_body_end
            && std::mem::read_unsigned($, 1) != 0x0D
            && std::mem::read_unsigned($, 1) != 0x0A)];
    }
    v6_eol_s eol;
};

// Resistance line (obdata return_diode_readings). Two forms:
//   Format A "=reading=net(pin)"  (leading '=' + parenthesis) -> reading, net, pin
//   Format B "net=reading"        -> net, reading (no pin)
struct v6_resistance_line_s {
    u8 lead = std::mem::read_unsigned($, 1) [[hidden]];
    if (lead == 0x3D) {
        padding[1]; // leading '='
        char reading[while($ < v6_body_end
            && std::mem::read_unsigned($, 1) != 0x3D
            && std::mem::read_unsigned($, 1) != 0x0D
            && std::mem::read_unsigned($, 1) != 0x0A)];
        if ($ < v6_body_end && std::mem::read_unsigned($, 1) == 0x3D)
            padding[1]; // '='
        char net[while($ < v6_body_end
            && std::mem::read_unsigned($, 1) != 0x28   // '('
            && std::mem::read_unsigned($, 1) != 0x0D
            && std::mem::read_unsigned($, 1) != 0x0A)];
        if ($ < v6_body_end && std::mem::read_unsigned($, 1) == 0x28) {
            padding[1]; // '('
            char pin[while($ < v6_body_end
                && std::mem::read_unsigned($, 1) != 0x29   // ')'
                && std::mem::read_unsigned($, 1) != 0x0D
                && std::mem::read_unsigned($, 1) != 0x0A)];
            if ($ < v6_body_end && std::mem::read_unsigned($, 1) == 0x29)
                padding[1]; // ')'
        }
        // obdata's regex matches a prefix; ignore anything after ")" up to EOL.
        u8 trailing[while($ < v6_body_end
            && std::mem::read_unsigned($, 1) != 0x0D
            && std::mem::read_unsigned($, 1) != 0x0A)] [[hidden]];
    } else {
        char net[while($ < v6_body_end
            && std::mem::read_unsigned($, 1) != 0x3D
            && std::mem::read_unsigned($, 1) != 0x0D
            && std::mem::read_unsigned($, 1) != 0x0A)];
        if ($ < v6_body_end && std::mem::read_unsigned($, 1) == 0x3D)
            padding[1]; // '='
        char reading[while($ < v6_body_end
            && std::mem::read_unsigned($, 1) != 0x0D
            && std::mem::read_unsigned($, 1) != 0x0A)];
    }
    v6_eol_s eol;
};

// Part-data line (obdata return_part_data): three whitespace-separated fields
// "part_name  line_description  part_pad_size (rest of line)".
struct v6_part_data_line_s {
    char part_name[while($ < v6_body_end
        && std::mem::read_unsigned($, 1) != 0x20   // space
        && std::mem::read_unsigned($, 1) != 0x09   // tab
        && std::mem::read_unsigned($, 1) != 0x0D
        && std::mem::read_unsigned($, 1) != 0x0A)];
    u8 ws1[while($ < v6_body_end
        && (std::mem::read_unsigned($, 1) == 0x20
            || std::mem::read_unsigned($, 1) == 0x09))] [[hidden]];
    char line_description[while($ < v6_body_end
        && std::mem::read_unsigned($, 1) != 0x20
        && std::mem::read_unsigned($, 1) != 0x09
        && std::mem::read_unsigned($, 1) != 0x0D
        && std::mem::read_unsigned($, 1) != 0x0A)];
    u8 ws2[while($ < v6_body_end
        && (std::mem::read_unsigned($, 1) == 0x20
            || std::mem::read_unsigned($, 1) == 0x09))] [[hidden]];
    char part_pad_size[while($ < v6_body_end
        && std::mem::read_unsigned($, 1) != 0x0D
        && std::mem::read_unsigned($, 1) != 0x0A)];
    v6_eol_s eol;
};

// One "===<header><term><body>" section. kind names it in the tree; the body is
// decoded per v6_body_shape.
struct v6_section_s {
    char separator[3] [[hidden]]; // "==="
    str kind = v6_section_kind($);
    u8  shape = v6_body_shape($) [[hidden]];
    char header[while(!std::mem::eof()
        && std::mem::read_unsigned($, 1) != 0x0D
        && std::mem::read_unsigned($, 1) != 0x0A)];
    v6_line_end_s terminator;
    u128 body_length = v6_next_sep($) - $ [[hidden]];
    v6_body_end = $ + body_length;
    if (body_length > 0) {
        if (shape == 1) {
            v6_voltage_line_s lines[while($ < v6_body_end)];
        } else if (shape == 2) {
            v6_resistance_line_s lines[while($ < v6_body_end)];
        } else if (shape == 4) {
            v6_resistance_diagram_line_s lines[while($ < v6_body_end)];
        } else if (shape == 5) {
            v6_signal_line_s lines[while($ < v6_body_end)];
        } else if (shape == 6) {
            v6_part_data_line_s lines[while($ < v6_body_end)];
        } else if (shape == 3) {
            char path[while($ < v6_body_end
                && std::mem::read_unsigned($, 1) != 0x0D
                && std::mem::read_unsigned($, 1) != 0x0A)];
            if ($ < v6_body_end)
                u8 path_end[v6_body_end - $] [[hidden]]; // trailing newline
        } else {
            char body[body_length]; // RFFE / PCB Attachment (JSON) / unknown
        }
    }
} [[name(kind)]];

// The whole metadata region: the "v6v6555v6v6" marker (plus its optional
// terminator, absorbed as whatever bytes precede the first "===") followed by
// the sections until end of file.
struct v6_metadata_s {
    u128 first_section = v6_next_sep($) [[hidden]];
    if (first_section > $) {
        char marker[first_section - $]; // "v6v6555v6v6" + optional terminator
    }
    v6_section_s sections[while(!std::mem::eof())];
};

// ---------------------------------------------------------------------------
// Placements
// ---------------------------------------------------------------------------
file_header_s header @ 0;
main_block_s main_data_block[while(!std::mem::eof())] @ $;
images_block images @ $;
net_block nets @ $;

// Trailing metadata sections (marker + "===" sections). When the file carries
// none, nets already end at EOF so this resolves to an empty region.
v6_metadata_s v6meta @ $;
