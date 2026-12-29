/* part_data_parser.js
 * Parser for part/pad data based on ImHex pattern structure
 * Handles the complex nested structure with headers, sub-blocks, and pin types
 */

class PartDataParser {
  constructor() {
    this.dataView = null;
    this.offset = 0;
  }

  // Text is GB2312 unless it is valid UTF-8, as in obdata.py
  decodeText(bytes) {
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch (error) {
      return new TextDecoder('gb18030').decode(bytes);
    }
  }

  // Initialize parser with decrypted ArrayBuffer
  init(arrayBuffer) {
    this.dataView = new DataView(arrayBuffer);
    this.offset = 0;
  }

  // Parse the part/pad structure
  parse(arrayBuffer) {
    this.init(arrayBuffer);
    
    const result = {
      header: this.parseHeader(),
      sub_blocks: []
    };

    // Parse sub-blocks until we reach part_size
    const partSize = result.header.part_size;
    
    const trimmedBuffer = arrayBuffer.slice(0, 4 + partSize);
    this.dataView = new DataView(trimmedBuffer);
    
    while (this.offset < this.dataView.byteLength) {
      const subBlock = this.parseSubBlock();
      if (subBlock) {
        result.sub_blocks.push(subBlock);
      } else {
        break; // End of sub-blocks
      }
    }

    return result;
  }

  // Parse header structure
  parseHeader() {
    const header = {
      part_size: this.dataView.getUint32(this.offset, true),
      part_x: 0,
      part_y: 0,
	  part_rotation:0,
      visibility: 0,
      part_group_name_size: 0,
      part_group_name: ''
    };
    this.offset += 4;

    // Skip padding 0x04-0x07
    this.offset += 4;

    header.part_x = this.dataView.getUint32(this.offset, true);
    this.offset += 4;

    header.part_y = this.dataView.getUint32(this.offset, true);
    this.offset += 4;

    // Read part rotation value
	header.part_rotation = this.dataView.getUint32(this.offset,true);
    this.offset += 4;

    header.visibility = this.dataView.getUint8(this.offset);
    this.offset += 1;

    // Skip padding 0x15
    this.offset += 1;

    header.part_group_name_size = this.dataView.getUint32(this.offset, true);
    this.offset += 4;

    // Read part group name
    if (header.part_group_name_size > 0) {
      const nameBytes = new Uint8Array(this.dataView.buffer, this.dataView.byteOffset + this.offset, header.part_group_name_size);
      header.part_group_name = this.decodeText(nameBytes);
      this.offset += header.part_group_name_size;
    }

    return header;
  }

  // Parse sub-blocks
  parseSubBlock() {
    if (this.offset >= this.dataView.byteLength) {
      return null;
    }

    const subTypeIdentifier = this.dataView.getUint8(this.offset);
    this.offset += 1;

    switch (subTypeIdentifier) {
      case 0x01:
        return this.parseSubType01();
      case 0x05:
        return this.parseSubType05();
      case 0x06:
        return this.parseSubType06();
      case 0x09:
        return this.parseSubType09();
      default:
        console.warn(`Unknown sub-type identifier: 0x${subTypeIdentifier.toString(16)} at offset ${this.offset}`);
        return null;
    }
  }

  // Parse sub-type 01 (Arc maybe)
  parseSubType01() {
    const blockSize = this.dataView.getUint32(this.offset, true);
    this.offset += 4;

    const layer = this.dataView.getUint32(this.offset, true);
    this.offset += 4;

    const x1 = this.dataView.getUint32(this.offset, true);
    this.offset += 4;

    const y1 = this.dataView.getUint32(this.offset, true);
    this.offset += 4;

    // Skip padding[block_size-12]
    const paddingSize = blockSize - 12;
    this.offset += paddingSize;

    return {
      type: 'sub_type_01',
      sub_type_identifier_01: 0x01,
      block_size: blockSize,
      layer,
      x1,
      y1,
      padding_size: paddingSize
    };
  }

  // Parse sub-type 05 (Line Segment)
  parseSubType05() {
    const blockSize = this.dataView.getUint32(this.offset, true);
    this.offset += 4;

    const layer = this.dataView.getUint32(this.offset, true);
    this.offset += 4;

    const x1 = this.dataView.getUint32(this.offset, true);
    this.offset += 4;

    const y1 = this.dataView.getUint32(this.offset, true);
    this.offset += 4;

    const x2 = this.dataView.getUint32(this.offset, true);
    this.offset += 4;

    const y2 = this.dataView.getUint32(this.offset, true);
    this.offset += 4;

    const scale = this.dataView.getUint32(this.offset, true);
    this.offset += 4;

    // Skip padding[4]
    this.offset += 4;

    return {
      type: 'sub_type_05',
      sub_type_identifier_05: 0x05,
      block_size: blockSize,
      layer,
      x1,
      y1,
      x2,
      y2,
      scale
    };
  }

  // Parse sub-type 06 (Labels/Part Names)
  parseSubType06() {
    const blockSize = this.dataView.getUint32(this.offset, true);
    this.offset += 4;

    const layer = this.dataView.getUint32(this.offset, true);
    this.offset += 4;

    const x = this.dataView.getUint32(this.offset, true);
    this.offset += 4;

    const y = this.dataView.getUint32(this.offset, true);
    this.offset += 4;

    const fontSize = this.dataView.getUint32(this.offset, true);
    this.offset += 4;

    const fontScale = this.dataView.getUint32(this.offset, true);
    this.offset += 4;

    // Skip padding[4]
    this.offset += 4;

    const visibility = this.dataView.getUint8(this.offset);
    this.offset += 1;

    // Skip padding[1]
    this.offset += 1;

    const labelSize = this.dataView.getUint32(this.offset, true);
    this.offset += 4;

    // Read label
    let label = '';
    if (labelSize > 0) {
      const labelBytes = new Uint8Array(this.dataView.buffer, this.dataView.byteOffset + this.offset, labelSize);
      label = this.decodeText(labelBytes);
      this.offset += labelSize;
    }

    return {
      type: 'sub_type_06',
      sub_type_identifier_06: 0x06,
      block_size: blockSize,
      layer,
      x,
      y,
      font_size: fontSize,
      font_scale: fontScale,
      visibility,
      label_size: labelSize,
      label
    };
  }

  // Parse sub-type 09 (Pins)
  parseSubType09() {
    const blockSize = this.dataView.getUint32(this.offset, true);
    this.offset += 4;

    const blockEnd = this.offset + blockSize;
    const un1 = this.dataView.getUint32(this.offset, true);
    this.offset += 4;

    const x = this.dataView.getUint32(this.offset, true);
    this.offset += 4;

    const y = this.dataView.getUint32(this.offset, true);
    this.offset += 4;

    const un2 = this.dataView.getUint32(this.offset, true);
    this.offset += 4;

    const pinRotation = this.dataView.getUint32(this.offset, true);
    this.offset += 4;

    const pinNameSize = this.dataView.getUint32(this.offset, true);
    this.offset += 4;

    // Read pin name
    let pinName = '';
    if (pinNameSize > 0) {
      const pinNameBytes = new Uint8Array(this.dataView.buffer, this.dataView.byteOffset + this.offset, pinNameSize);
      pinName = this.decodeText(pinNameBytes);
      this.offset += pinNameSize;
    }

    const height = this.dataView.getUint32(this.offset, true);
    this.offset += 4;

    const width = this.dataView.getUint32(this.offset, true);
    this.offset += 4;

    // Rest of the three pad outlines (two sizes and a shape) and 5 more bytes
    this.offset += 24;
    const subParts = [this.parsePinNet(blockEnd)];
    this.offset = blockEnd;

    return {
      type: 'sub_type_09',
      sub_type_identifier_09: 0x09,
      block_size: blockSize,
      un1,
      x,
      y,
      un2,
      pin_rotation: pinRotation,
      pin_name_size: pinNameSize,
      pin_name: pinName,
      height,
      width,
      sub_parts: subParts
    };
  }

  // Parse the net index and the diode reading that may follow it
  parsePinNet(blockEnd) {
    const netIndex = this.dataView.getUint32(this.offset, true);
    this.offset += 4;

    // The reading is absent, length field included, when the net index ends the
    // block. Reading a length anyway picks up the next sub-block's header, and
    // the bogus length throws, which drops the whole part.
    let diodeReadingSize = 0;
    let diodeReading = '';
    if (this.offset < blockEnd) {
      diodeReadingSize = this.dataView.getUint32(this.offset, true);
      this.offset += 4;
      const diodeReadingBytes = new Uint8Array(this.dataView.buffer, this.dataView.byteOffset + this.offset, diodeReadingSize);
      diodeReading = this.decodeText(diodeReadingBytes);
      this.offset += diodeReadingSize;
    }

    return {
      type: 'pin_sub_type_00',
      net_index: netIndex,
      diode_reading_size: diodeReadingSize,
      diode_reading: diodeReading
    };
  }
}

// Export for use in other modules
if (typeof module !== 'undefined' && module.exports) {
  module.exports = PartDataParser;
}
