/* DES in ECB mode, decryption only. Part blocks are encrypted with it. */

"use strict";

const Des = (() => {
  // Each S-box as 64 hex digits, row by row.
  const S = [
    "e4d12fb83a6c5907" + "0f74e2d1a6cb9538" + "41e8d62bfc973a50" + "fc8249175b3ea06d",
    "f18e6b34972dc05a" + "3d47f28ec01a69b5" + "0e7ba4d158c6932f" + "d8a13f42b67c05e9",
    "a09e63f51dc7b428" + "d709346a285ecbf1" + "d6498f30b12c5ae7" + "1ad069874fe3b52c",
    "7de3069a1285bc4f" + "d8b56f03472c1ae9" + "a690cb7df13e5284" + "3f06a1d8945bc72e",
    "2c417ab6853fd0e9" + "eb2c47d150fa3986" + "421bad78f9c5630e" + "b8c71e2d6f09a453",
    "c1af92680d34e75b" + "af427c9561de0b38" + "9ef528c3704a1db6" + "432c95fabe17608d",
    "4b2ef08d3c975a61" + "d0b7491ae35c2f86" + "14bdc37eaf680592" + "6bd814a7950fe23c",
    "d2846fb1a93e50c7" + "1fd8a374c56b0e92" + "7b419ce206adf358" + "21e74a8dfc90356b",
  ];
  const P = [
    16, 7, 20, 21, 29, 12, 28, 17, 1, 15, 23, 26, 5, 18, 31, 10,
    2, 8, 24, 14, 32, 27, 3, 9, 19, 13, 30, 6, 22, 11, 4, 25,
  ];
  const PC1 = [
    57, 49, 41, 33, 25, 17, 9, 1, 58, 50, 42, 34, 26, 18, 10, 2, 59, 51, 43, 35, 27, 19, 11, 3, 60, 52, 44, 36,
    63, 55, 47, 39, 31, 23, 15, 7, 62, 54, 46, 38, 30, 22, 14, 6, 61, 53, 45, 37, 29, 21, 13, 5, 28, 20, 12, 4,
  ];
  const PC2 = [
    14, 17, 11, 24, 1, 5, 3, 28, 15, 6, 21, 10, 23, 19, 12, 4, 26, 8, 16, 7, 27, 20, 13, 2,
    41, 52, 31, 37, 47, 55, 30, 40, 51, 45, 33, 48, 44, 49, 39, 56, 34, 53, 46, 42, 50, 36, 29, 32,
  ];
  const SHIFTS = [1, 1, 2, 2, 2, 2, 2, 2, 1, 2, 2, 2, 2, 2, 2, 1];

  // S-box output already moved through P, indexed by box * 64 + six input bits.
  const SP = new Int32Array(512);
  for (let box = 0; box < 8; box++) {
    for (let input = 0; input < 64; input++) {
      const row = ((input >> 4) & 2) | (input & 1);
      const nibble = parseInt(S[box][row * 16 + ((input >> 1) & 15)], 16);
      const word = nibble << (28 - box * 4);
      let out = 0;
      for (let i = 0; i < 32; i++) out |= ((word >>> (32 - P[i])) & 1) << (31 - i);
      SP[box * 64 + input] = out;
    }
  }

  // Sixteen round keys in decryption order, as eight six-bit groups each.
  function schedule(key) {
    let bits = PC1.map((n) => (key[(n - 1) >> 3] >> (7 - ((n - 1) & 7))) & 1);
    const keys = new Uint8Array(128);
    for (let round = 0; round < 16; round++) {
      const n = SHIFTS[round];
      const c = bits.slice(0, 28);
      const d = bits.slice(28);
      bits = [...c.slice(n), ...c.slice(0, n), ...d.slice(n), ...d.slice(0, n)];
      for (let group = 0; group < 8; group++) {
        let v = 0;
        for (let i = 0; i < 6; i++) v = (v << 1) | bits[PC2[group * 6 + i] - 1];
        keys[(15 - round) * 8 + group] = v;
      }
    }
    return keys;
  }

  // Trailing bytes that do not fill a block are copied as they are.
  function decrypt(keys, input) {
    const out = new Uint8Array(input);
    for (let p = 0; p + 8 <= out.length; p += 8) {
      let l = (out[p] << 24) | (out[p + 1] << 16) | (out[p + 2] << 8) | out[p + 3];
      let r = (out[p + 4] << 24) | (out[p + 5] << 16) | (out[p + 6] << 8) | out[p + 7];
      let t;
      t = ((l >>> 4) ^ r) & 0x0f0f0f0f; r ^= t; l ^= t << 4;
      t = ((l >>> 16) ^ r) & 0xffff; r ^= t; l ^= t << 16;
      t = ((r >>> 2) ^ l) & 0x33333333; l ^= t; r ^= t << 2;
      t = ((r >>> 8) ^ l) & 0xff00ff; l ^= t; r ^= t << 8;
      t = ((l >>> 1) ^ r) & 0x55555555; r ^= t; l ^= t << 1;
      for (let k = 0; k < 128; k += 8) {
        // The expansion takes six neighbouring bits for every four, wrapping around.
        const x =
          SP[(((r >>> 27) | (r << 5)) & 63) ^ keys[k]] ^
          SP[64 + (((r >>> 23) & 63) ^ keys[k + 1])] ^
          SP[128 + (((r >>> 19) & 63) ^ keys[k + 2])] ^
          SP[192 + (((r >>> 15) & 63) ^ keys[k + 3])] ^
          SP[256 + (((r >>> 11) & 63) ^ keys[k + 4])] ^
          SP[320 + (((r >>> 7) & 63) ^ keys[k + 5])] ^
          SP[384 + (((r >>> 3) & 63) ^ keys[k + 6])] ^
          SP[448 + ((((r << 1) | (r >>> 31)) & 63) ^ keys[k + 7])];
        t = l ^ x;
        l = r;
        r = t;
      }
      t = l; l = r; r = t;
      t = ((l >>> 1) ^ r) & 0x55555555; r ^= t; l ^= t << 1;
      t = ((r >>> 8) ^ l) & 0xff00ff; l ^= t; r ^= t << 8;
      t = ((r >>> 2) ^ l) & 0x33333333; l ^= t; r ^= t << 2;
      t = ((l >>> 16) ^ r) & 0xffff; r ^= t; l ^= t << 16;
      t = ((l >>> 4) ^ r) & 0x0f0f0f0f; r ^= t; l ^= t << 4;
      out[p] = l >>> 24; out[p + 1] = l >>> 16; out[p + 2] = l >>> 8; out[p + 3] = l;
      out[p + 4] = r >>> 24; out[p + 5] = r >>> 16; out[p + 6] = r >>> 8; out[p + 7] = r;
    }
    return out;
  }

  return { schedule, decrypt };
})();

if (typeof module !== "undefined" && module.exports) module.exports = Des;
