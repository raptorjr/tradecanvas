---
'@tradecanvas/core': patch
'@tradecanvas/chart': patch
---

Emit a drawing update when a pointer move or resize commits, so chart synchronization, host persistence and drawing-linked alerts receive the new coordinates. Selection clicks and cancelled drags do not emit a committed update.
