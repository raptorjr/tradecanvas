import type { Point, ViewportState } from '@tradecanvas/commons';
import { PRICE_AXIS_WIDTH } from '@tradecanvas/commons';
import { hLine } from '../charts/pixelGrid.js';

/** Whether a line at `y` lies on the main plot (not above it, nor over the time axis or a pane below). */
export function inPlot(y: number, viewport: ViewportState): boolean {
  const { chartRect } = viewport;
  return y >= chartRect.y && y <= chartRect.y + chartRect.height;
}

/**
 * Whether a line let go at `pos` counts as dropped at its price. The price axis
 * does too: a thumb dragging a line down often ends there, still on the scale.
 */
export function droppedOnPlot(pos: Point, viewport: ViewportState): boolean {
  const { chartRect } = viewport;
  return inPlot(pos.y, viewport) && pos.x >= chartRect.x && pos.x <= chartRect.x + chartRect.width + PRICE_AXIS_WIDTH;
}

/** `y` kept on the main plot. */
export function clampToPlot(y: number, viewport: ViewportState): number {
  const { chartRect } = viewport;
  return Math.min(Math.max(y, chartRect.y), chartRect.y + chartRect.height);
}

/** A price's line across the plot at `y`, on the pixel grid, `dash` empty for solid. */
export function levelLine(ctx: CanvasRenderingContext2D, viewport: ViewportState, y: number, color: string, dash: readonly number[]): void {
  const { chartRect } = viewport;
  ctx.setLineDash(dash as number[]);
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  ctx.beginPath();
  hLine(ctx, chartRect.x, chartRect.x + chartRect.width, Math.round(y) + 0.5);
  ctx.stroke();
  ctx.setLineDash([]);
}
