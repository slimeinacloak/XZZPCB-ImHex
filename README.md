# XZZPCB Boardviewer and Decoding

## Boardviewer

https://slimeinacloak.github.io/XZZPCB-ImHex/

Opens `.pcb` files, and JSON exported from ImHex with the XZZPCB pattern. Files stay on your device.

- Draws every copper layer, pads with their real shape and holes, vias with the layers they join, silkscreen, solder mask, text, board outline and openings.
- Draws components on their pads: capacitors, resistors, inductors, diodes, chips, and parts with legs such as SOT-23. Files hold no component bodies, so their look is worked out from the pads, names and nets. Chips turn see-through up close so their pins stay readable, which can be switched off.
- Shows the board as the file draws it, or folded into one two-sided board seen from the top or the bottom.
- Selecting a pad, part or net highlights the whole net through all layers, with its diode reading, voltage and notes where the file has them.
- Searches parts, values and nets.
- Opens the older board revision that some files also hold.

The background pictures a file names are not stored in it, so they are not shown.

My repair server for the latest XZZ files and more :) https://discord.gg/TWU4vJwyht

Support my future efforts to make repair tools and info free and open in the future :3 https://slimeinacloak.github.io/crypto

## ImHex

XZZPCB file format reader using ImHex ([WerWolv/ImHex](https://github.com/WerWolv/ImHex))

With help from Paul Daniels ([@inflex](https://github.com/inflex)), Muerto ([@MuertoGB](https://github.com/MuertoGB)), and more

(Decryption not necessary to open in my OBV fork, only used to examine the file structure in ImHex) 

## BVR converter

`xzz_to_bvr.py` converts an XZZPCB `.pcb` file into a BVR3 (`BVRAW_FORMAT_3`) boardview that opens in OpenBoardView and FlexBV.

```
python3 xzz_to_bvr.py board.pcb [board.bvr]
```

It needs `pycryptodome` and sits next to `obdata.py`, which it uses for decryption and the diode reading / voltage metadata.

- Parts carry their outline, pins carry their net, pad size, and diode reading / voltage as the pin comment. Non-square pads carry a rotated pad rectangle.
- XZZ files usually draw the bottom side as a mirrored copy of the board next to the top side. The converter detects the two copies from the board outline and folds the bottom one back under the top, so the output is a single two-sided board. The left copy (or the upper copy when stacked) is the top side unless the pins carry bottom-layer markers.
- Openings inside the board, such as the one for the cameras, are part of the outline.
- Boards whose outline is not two mirrored copies are written as drawn, on the top side.
- Test pads go to the `...` dummy part. Vias and traces are not part of BVR3 and are skipped.
