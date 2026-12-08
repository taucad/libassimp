---
libassimp: patch
---

Move the build tooling to cmake-js 9, whose tar 8 fixes the node-tar extraction advisories, and pin cross-spawn 7.1.2, ws 8.23.1 and dompurify 3.5.1 for the high-severity audit gate. The package's runtime is unchanged.
