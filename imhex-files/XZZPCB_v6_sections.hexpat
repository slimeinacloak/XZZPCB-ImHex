#pragma description XZZPCB v6v6555v6v6 metadata sections (standalone)
#pragma endian little
#pragma pattern_limit 6000000

// Standalone view of the trailing "v6v6555v6v6" metadata, for a file holding only
// that region or a single section. Use XZZPCB.hexpat on a whole de-xored .pcb.
//
// Layout:
//   "v6v6555v6v6" <line end?>              marker, may be absent
//   ( "===" <header> <line end> <body> )*  sections, back to back, until EOF
// A line end is CR, LF or CRLF. A body runs to the next "===" or EOF. Labels and
// record fields match obdata.py.
//
// The parser below is identical in XZZPCB.hexpat, XZZPCB Decrypted.hexpat and this
// file: edit all three together.

import std.mem;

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

v6_metadata_s v6meta @ 0x00;
