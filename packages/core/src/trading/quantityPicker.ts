import type { Point, Theme, ViewportState } from '@tradecanvas/commons';
import { fillTag, tagPath } from '../ui/shapes.js';
import { labelTextColor } from '../ui/axisValueLabels.js';

/** Up to this many contracts the row offers every number; above it, the host's presets. */
const ALL_NUMBERS_MAX = 10;
/** Used above that when the host gives none. */
const DEFAULT_PRESETS: readonly number[] = [1, 2, 3, 5, 10];
/** How far a pointer slides from one number to the next, px: less where there is less room. */
const STEP_MAX = 24;
const STEP_MIN = 10;
/** Kept free at the plot's edges, px. */
const EDGE = 4;
const CELL_MAX = 28;
const ROW_HEIGHT = 30;
/** From the line to the row: a fingertip covers about this much around the press. */
const FINGER_CLEARANCE = 30;
/**
 * How far up or down, px, takes the line along and fixes the number. More than
 * an ordinary drag's: a finger sliding sideways never moves quite level.
 */
export const PICKER_LOCK_DISTANCE = 14;
/** The least sideways movement, px, that counts as sliding. */
export const PICKER_SLIDE_DISTANCE = 5;

/** The numbers offered for a line of `quantity`: always from one up to all of it. */
export function quantityChoices(quantity: number, presets: readonly number[] = DEFAULT_PRESETS): number[] {
  if (quantity <= ALL_NUMBERS_MAX) return Array.from({ length: quantity }, (_, i) => i + 1);
  const own = presets.filter((n) => Number.isSafeInteger(n) && n > 0 && n < quantity);
  return [...new Set([1, ...own, quantity])].sort((a, b) => a - b);
}

/** Between one number and the next for a press at `startX`, px. */
export function slideStep(count: number, startX: number, viewport: ViewportState): number {
  const { chartRect: r } = viewport;
  const room = r.x + r.width - EDGE - startX;
  return count > 1 ? Math.min(STEP_MAX, Math.max(STEP_MIN, room / (count - 1))) : STEP_MAX;
}

/** The row of numbers, clear of the finger: above the line, or below it at the top of the plot. */
export function drawQuantityPicker(
  ctx: CanvasRenderingContext2D, choices: readonly number[], selected: number, press: Point, lineY: number,
  color: string, viewport: ViewportState, theme: Theme,
): void {
  const { chartRect: r } = viewport;
  const cell = Math.min(CELL_MAX, (r.width - EDGE * 2) / choices.length);
  const width = cell * choices.length;
  const x = Math.round(Math.max(r.x + EDGE, Math.min(press.x - cell / 2, r.x + r.width - EDGE - width)));
  const above = lineY - FINGER_CLEARANCE - ROW_HEIGHT;
  const y = Math.round(above >= r.y + EDGE ? above : lineY + FINGER_CLEARANCE);
  ctx.save();
  ctx.fillStyle = theme.background;
  fillTag(ctx, x, y, width, ROW_HEIGHT, theme);
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  tagPath(ctx, x + 0.5, y + 0.5, width - 1, ROW_HEIGHT - 1, theme);
  ctx.stroke();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  choices.forEach((n, i) => {
    const on = n === selected;
    if (on) {
      ctx.fillStyle = color;
      fillTag(ctx, x + i * cell, y, cell, ROW_HEIGHT, theme);
    }
    ctx.font = `${on ? '700 ' : ''}${on ? theme.font.sizeMedium : theme.font.sizeSmall}px ${theme.font.family}`;
    ctx.fillStyle = on ? labelTextColor(color) : theme.text;
    ctx.fillText(String(n), x + (i + 0.5) * cell, y + ROW_HEIGHT / 2);
  });
  ctx.restore();
}
