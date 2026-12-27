---
'@tradecanvas/commons': patch
'@tradecanvas/core': patch
'@tradecanvas/chart': minor
---

For a chart on a phone: `autoScaleCorner` puts an auto-scale switch under the price scale; `openSettings({ live, onBack })` opens the Chart Settings without OK and Cancel, with a way back to your own menu; `setCrosshairPriceStep` makes the crosshair's label read only prices the market trades at. The price scale is 8 px narrower, with room for the bar countdown when that is the widest text on it. A widget whose bars are the host's now shows the new symbol behind the bars after `setSymbol`.
