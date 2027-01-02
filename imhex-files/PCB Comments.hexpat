#pragma endian little
#pragma loop_limit 1000000
#pragma pattern_limit 1000000
#pragma array_limit 100000

#include <std/core.pat>
#include <std/io.pat>
#include <std/math.pat>
#include <std/mem.pat>
#include <std/string.pat>

// Type 29 reply to a board download: UTF-8 text, lines end in CRLF or LF.
// The files are typed by hand, so a missing or doubled bracket is normal: every
// block and group also ends where the next one starts.

enum SectionKind : u8 {
    Circuits,   // 电路分类: {fault [circuit  label = nets ] }
    BoardTypes, // 厂家识别: { type=threshold(nets) }
    NetNames,   // 网络名: {signal  expected reading  type=nets }
    Faults,     // 故障: {fault  signal names }
    Unknown
};

// Only used in the computer file. No prefix means the net contains the keyword.
enum MatchMode : char {
    StartsWith = '!',
    EndsWith   = '@',
    Exact      = '$'
};

SectionKind section_kind = SectionKind::Unknown;

fn byte_at(u128 address) {
    if (address >= std::mem::size())
        return 0;
    return std::mem::read_unsigned(address, 1);
};

fn is_space(u128 address) {
    u8 c = byte_at(address);
    return c == ' ' || c == '\t' || c == '\r' || c == '\n';
};

fn starts_with(u128 address, str text) {
    u128 length = std::string::length(text);
    if (address + length > std::mem::size())
        return false;
    return std::mem::read_string(address, length) == text;
};

fn skip_space(u128 address) {
    while (is_space(address))
        address += 1;
    return address;
};

fn skip_separators(u128 address, u128 end) {
    while (address < end && (is_space(address) || byte_at(address) == ','))
        address += 1;
    return address;
};

fn trim_end(u128 start, u128 end) {
    while (end > start && is_space(end - 1))
        end -= 1;
    return end;
};

// End of the text on this line, without trailing whitespace
fn line_end(u128 address) {
    u128 end = address;
    while (end < std::mem::size() && byte_at(end) != '\n')
        end += 1;
    return trim_end(address, end);
};

// Returns end if the character is not found
fn find_char(u128 address, u128 end, char c) {
    while (address < end && byte_at(address) != c)
        address += 1;
    return address;
};

// One block in the computer file is closed with a fullwidth bracket
fn close_brace_size(u128 address) {
    if (byte_at(address) == '}')
        return 1;
    if (starts_with(address, "｝"))
        return 3;
    return 0;
};

fn at_block_end(u128 address) {
    return address >= std::mem::size() || byte_at(address) == '{' ||
        close_brace_size(address) > 0 || starts_with(address, "===");
};

fn at_group_end(u128 address) {
    return at_block_end(address) || byte_at(address) == '[' || byte_at(address) == ']';
};

fn or_unnamed(str name) {
    if (std::string::length(name) == 0)
        return "(unnamed)";
    return name;
};

fn format_text(ref auto line) { return line.text; };
fn format_net(ref auto net) { return net.net_name; };
fn format_nets(ref auto line) {
    str result = "";
    for (u32 i = 0, i < line.net_count, i += 1) {
        if (i > 0)
            result += ", ";
        result += line.nets[i].net_name;
    }
    return result;
};

struct Whitespace {
    padding[skip_space($) - $];
} [[inline, hidden]];

struct TextLine {
    char text[line_end($) - $];
    Whitespace whitespace;
} [[format("format_text")]];

struct Net<auto End> {
    if (section_kind != SectionKind::Circuits &&
        (byte_at($) == '$' || byte_at($) == '@' || byte_at($) == '!'))
        MatchMode match_mode;
    char net_name[trim_end($, find_char($, End, ',')) - $];
    padding[skip_separators($, End) - $];
} [[format("format_net")]];

// label = net, net, ...
struct NetLine {
    u128 end = line_end($);
    u128 equals = find_char($, end, '=');
    if (equals < end) {
        char label[trim_end($, equals) - $];
        padding[equals - $];
        char equals_sign;
    } else {
        str label = "(continued)"; // The list wraps onto a second line once
    }
    padding[skip_separators($, end) - $];
    Net<end> nets[while($ < end)];
    u32 net_count = std::core::member_count(nets);
    Whitespace whitespace;
} [[name(label), format("format_nets")]];

// type=threshold(net, net, ...): a board is this type once threshold nets match
struct BoardType {
    u128 end = line_end($);
    char label[trim_end($, find_char($, end, '=')) - $];
    padding[find_char($, end, '=') - $];
    char equals_sign;
    padding[skip_space($) - $];
    char threshold[trim_end($, find_char($, end, '(')) - $];
    padding[find_char($, end, '(') - $];
    char open_paren;
    u128 list_end = find_char($, end, ')');
    padding[skip_separators($, list_end) - $];
    Net<list_end> nets[while($ < list_end)];
    u32 net_count = std::core::member_count(nets);
    padding[end - $];
    Whitespace whitespace;
} [[name(label), format("format_nets")]];

struct StrayBracket {
    char bracket[std::math::max(close_brace_size($), 1)];
    Whitespace whitespace;
};

struct CircuitLine {
    if (find_char($, line_end($), '=') < line_end($))
        NetLine signal;
    else
        TextLine note;
} [[inline]];

struct Group {
    char open_bracket; // ']' where it is mistyped
    padding[skip_space($) - $];
    char group_name[line_end($) - $];
    Whitespace whitespace;
    CircuitLine lines[while(!at_group_end($))] [[inline]];
    if (byte_at($) == ']') {
        char close_bracket;
        Whitespace whitespace_end;
    }
} [[name(or_unnamed(group_name))]];

struct CircuitItem {
    if (byte_at($) == '[' || (byte_at($) == ']' && line_end($) > $ + 1))
        Group group;
    else if (byte_at($) == ']')
        StrayBracket stray;
    else
        CircuitLine line;
} [[inline]];

struct NetNameBody {
    TextLine expected; // "-" when there is no fixed reading
    NetLine boards[while(!at_block_end($))] [[inline]];
} [[inline]];

struct Block {
    char open_brace;
    char block_name[line_end($) - $];
    Whitespace whitespace;

    match (section_kind) {
        (SectionKind::BoardTypes): BoardType types[while(!at_block_end($))] [[inline]];
        (SectionKind::NetNames): NetNameBody body;
        (SectionKind::Faults): TextLine signals[while(!at_block_end($))];
        (_): CircuitItem items[while(!at_block_end($))] [[inline]];
    }

    if (close_brace_size($) > 0) {
        char close_brace[close_brace_size($)];
        Whitespace whitespace_end;
    } else {
        std::print("Block '{}' is not closed, ends at 0x{:X}", block_name, $);
    }
} [[name(or_unnamed(block_name))]];

// 屏蔽 (masked): a signal without braces. The fault lists still name it.
struct MaskedBlock {
    TextLine marker;
    char block_name[line_end($) - $];
    Whitespace whitespace;
    NetNameBody body;
} [[name(std::format("{} (masked)", block_name))]];

struct SectionItem {
    if (byte_at($) == '{')
        Block block;
    else if (close_brace_size($) > 0)
        StrayBracket stray;
    else if (section_kind == SectionKind::NetNames && starts_with($, "屏蔽"))
        MaskedBlock masked;
    else
        TextLine note;
} [[inline]];

fn kind_of(str section_name) {
    match (section_name) {
        ("电路分类"): return SectionKind::Circuits;
        ("厂家识别"): return SectionKind::BoardTypes;
        ("网络名"): return SectionKind::NetNames;
        ("故障"): return SectionKind::Faults;
    }
    std::warning(std::format("Unknown section '{}'", section_name));
    return SectionKind::Unknown;
};

struct Section {
    char marker[3]; // ===
    char section_name[line_end($) - $];
    section_kind = kind_of(section_name);
    Whitespace whitespace;
    SectionItem items[while(!std::mem::eof() && !starts_with($, "==="))] [[inline]];
} [[name(section_name)]];

struct Comments {
    Whitespace whitespace;
    TextLine title; // <<电脑时序>> computer power sequence, <<手机故障引导>> phone fault guide
    TextLine notes[while(!std::mem::eof() && !starts_with($, "==="))];
    Section sections[while(!std::mem::eof())] [[inline]];
};

Comments comments @ 0x00;
