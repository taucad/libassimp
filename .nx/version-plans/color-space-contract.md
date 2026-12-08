---
libassimp: minor
---

Colours keep their appearance across every conversion. The engine now holds colours linear and converts only where a format is read or written: glTF and USD store linear values, and every other format stores display (sRGB) values. A glTF material authored as `#00987C` exports as `displaycolor="#00987CFF"` in 3MF, `Kd 0 0.596 0.486` in OBJ, and the same in FBX, COLLADA and STEP, where it used to come out as `#005033`. Importing those formats gives glTF the matching linear `baseColorFactor` instead of a washed-out one. 8-bit colours round to nearest instead of truncating, so a hex colour survives export and import unchanged, and STEP mesh export writes each mesh's material colour instead of grey.

Breaking: 3MF, OBJ, FBX, COLLADA, PLY and STEP output bytes change wherever a colour is written, glTF and USD outputs change wherever their source was one of those formats, and the `assjson` dump shows linear colour values. A conformance suite exports two known colours to every format and imports them back on both backends, and fails on any export format added without a colour decision.
