# XZZPCB Boardviewer and Decoding

## Boardviewer

https://slimeinacloak.github.io/XZZPCB-ImHex/

Supports net view, trace layers if the board has them, diode readings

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
