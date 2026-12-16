---
'pixi-charts': patch
---

Resolve chart initialization after the first Pixi frame, share concurrent initialization, and reject pending initialization when the chart is destroyed.
