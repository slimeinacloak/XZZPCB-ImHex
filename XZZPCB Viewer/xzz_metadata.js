/* Reads the text sections behind the "v6v6555v6v6" marker: measurements,
 * component values, aliases and notes. */

"use strict";

const XzzMetadata = (() => {
  const decodeText = (typeof XzzParser !== "undefined" ? XzzParser : require("./xzz_parser.js")).decodeText;
  const MARKER = "v6v6555v6v6";

  const empty = () => ({
    parts: new Map(), // name -> { value, alias, size }
    pinReading: new Map(), // "part\0pin" -> reading
    pinAlias: new Map(),
    netReading: new Map(),
    netVoltage: new Map(),
    netAlias: new Map(),
    netNote: new Map(),
    rffe: null,
    schematic: "",
  });

  const pinKey = (part, pin) => `${part}\0${pin}`;

  function splitSections(bytes) {
    const starts = [];
    for (let i = 0; i + 3 <= bytes.length; ) {
      if (bytes[i] === 0x3d && bytes[i + 1] === 0x3d && bytes[i + 2] === 0x3d) {
        starts.push(i);
        i += 3;
      } else i++;
    }
    return starts.map((start, n) => bytes.subarray(start + 3, starts[n + 1] ?? bytes.length));
  }

  function pairs(text, add) {
    for (const line of text.split("\n")) {
      const at = line.indexOf("=");
      if (at < 0) continue;
      const key = line.slice(0, at).trim();
      const value = line.slice(at + 1).trim();
      if (key && value) add(key, value);
    }
  }

  const tidyReading = (r) => (/^(ol|na)$/i.test(r.trim()) ? r.trim().toUpperCase() : r.trim());
  const tidyVoltage = (v) => v.trim().replace(/,/g, ".").replace(/(\d)$/, "$1V");

  // Lines are either "=reading=part(pin)" or "net=reading".
  function readings(meta, text) {
    for (const line of text.split("\n")) {
      const pin = line.trim().match(/^=([^=]*)=([^(]+)\(([^)]*)\)/);
      if (pin) {
        if (pin[1].trim()) meta.pinReading.set(pinKey(pin[2], pin[3]), tidyReading(pin[1]));
      } else {
        pairs(line, (net, reading) => meta.netReading.set(net, tidyReading(reading)));
      }
    }
  }

  function partOf(meta, name) {
    let part = meta.parts.get(name);
    if (!part) meta.parts.set(name, (part = { value: "", alias: "", size: "" }));
    return part;
  }

  const field = (object, key) => {
    const v = object?.[key];
    return typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "";
  };
  const list = (v) => (Array.isArray(v) ? v : []);

  function attachment(meta, json) {
    for (const entry of list(json.part)) {
      const name = field(entry, "reference");
      if (!name) continue;
      const part = partOf(meta, name);
      part.value = field(entry, "value") || part.value;
      part.alias = field(entry, "alias") || part.alias;
      for (const pad of list(entry.pad)) {
        const key = pinKey(name, field(pad, "name"));
        const reading = field(pad, "diode");
        const alias = field(pad, "alias");
        if (reading) meta.pinReading.set(key, tidyReading(reading));
        if (alias) meta.pinAlias.set(key, alias);
      }
    }
    for (const net of list(json.net)) {
      const alias = field(net, "alias");
      if (alias) meta.netAlias.set(field(net, "name"), alias);
    }
  }

  function readSection(meta, title, text) {
    switch (title) {
      case "PCB附加":
        attachment(meta, JSON.parse(text));
        return;
      case "阻值":
      case "阻值表":
      case "阻值图":
        readings(meta, text);
        return;
      case "电压":
        pairs(text, (net, v) => meta.netVoltage.set(net, tidyVoltage(v)));
        return;
      case "信号":
        pairs(text, (net, note) => meta.netNote.set(net, note));
        return;
      case "RFFE":
        meta.rffe = JSON.parse(text);
        return;
      case "原理图":
        meta.schematic = text;
        return;
      case "": // Lines of "reference value size"
        for (const line of text.split("\n")) {
          const [name, value, ...size] = line.trim().split(/\s+/);
          if (name && value) Object.assign(partOf(meta, name), { value, size: size.join(" ") });
        }
    }
  }

  // `trailer` is what follows the net block. A damaged section is left out.
  function parse(trailer) {
    const meta = empty();
    if (String.fromCharCode(...trailer.subarray(0, MARKER.length)) !== MARKER) return meta;
    for (const section of splitSections(trailer.subarray(MARKER.length))) {
      let end = section.findIndex((b) => b === 0x0a || b === 0x0d);
      if (end < 0) end = section.length;
      const text = decodeText(section.subarray(end));
      if (!text) continue;
      try {
        readSection(meta, decodeText(section.subarray(0, end)), text);
      } catch (error) {
        console.warn("Skipped a metadata section:", error);
      }
    }
    return meta;
  }

  return { parse, empty, pinKey };
})();

if (typeof module !== "undefined" && module.exports) module.exports = XzzMetadata;
