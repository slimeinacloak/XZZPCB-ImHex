#include <std/mem.pat>
#include <std/string.pat>

// One decrypted part block, as written by XZZPCB_Decrypt.py -e. The structs match
// XZZPCB Decrypted.hexpat, which describes the units and layers: edit both together.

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

struct part_s {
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
    padding[std::mem::size() - $];
};

part_s part @ 0x00;
