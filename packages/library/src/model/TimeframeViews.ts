/**
 * Where a chart looks when its timeframe changes: at the latest bar, or at a
 * moment in the past. Either is kept across the switch.
 */
export type TimeframeAnchor = { latest: true } | { latest: false; time: number };

/** The parts of the viewport state a timeframe view reads. */
export interface TimeframeViewState {
  barWidth: number;
  barSpacing: number;
  offset: number;
  chartRect: { width: number };
}

/** A view moved by less than this many pixels was not moved by the user. */
const MOVED_PX = 0.5;
/** A zoom changed by less than this many pixels per bar was not changed. */
const ZOOMED_PX = 0.01;

/**
 * The moment at the centre of the plot, in the bars' own time unit, read
 * between the two bars either side of it. Past the last bar, `barDuration`
 * (the bars' interval in their own unit) carries it on. Null without bars
 * or a width.
 */
export function centreTime(
  data: ArrayLike<{ time: number }>,
  view: TimeframeViewState,
  barDuration: number,
): number | null {
  const unit = view.barWidth + view.barSpacing;
  if (data.length === 0 || !(unit > 0) || !(view.chartRect.width > 0)) return null;
  const position = (view.offset + view.chartRect.width / 2) / unit;
  const index = Math.max(0, Math.min(data.length - 1, Math.floor(position)));
  const fraction = Math.max(0, Math.min(1, position - index));
  const start = data[index].time;
  const next = index + 1 < data.length ? data[index + 1].time : start + (Number.isFinite(barDuration) ? barDuration : 0);
  return start + fraction * (next - start);
}

/**
 * Each timeframe's zoom, and the moment the chart was looking at when the
 * timeframe last changed. The series of the new timeframe often comes later
 * (a stream, a fetch), so the view to give it waits until then.
 *
 * The anchor stays as it was while the user leaves the view alone: switching
 * 1m, 1h, 1m without touching the chart comes back to the same moment, even
 * where the 1h series could not centre it (the edge of the data).
 */
export class TimeframeViews {
  private readonly zoom = new Map<string, number>();
  private anchor: TimeframeAnchor | null = null;
  private pending: string | null = null;
  /** The view last placed, to tell whether the user has moved it since. */
  private placed: { offset: number; unit: number } | null = null;

  /**
   * Leaving `previous` for `next`: remember `previous`'s zoom and where the
   * chart looks, unless it is still where it was placed. `atEnd`: at the
   * latest bar. Without a moment to keep (no bars), the next series opens
   * as it would without this.
   */
  leave(previous: string, next: string, view: TimeframeViewState, atEnd: boolean, time: number | null): void {
    // Switched again before `previous`'s series came: the screen still shows
    // the one before, whose zoom is not `previous`'s; the anchor still holds.
    const waiting = this.pending === previous && this.placed === null;
    if (!waiting) {
      const unit = view.barWidth + view.barSpacing;
      if (time === null || !(unit > 0)) {
        this.cancel();
        return;
      }
      this.zoom.set(previous, unit);
      if (!this.anchor || this.moved(view)) this.anchor = atEnd ? { latest: true } : { latest: false, time };
    } else if (!this.anchor) {
      this.cancel();
      return;
    }
    this.pending = next;
    this.placed = null;
  }

  /**
   * The anchor waiting for `timeframe`'s series. Null when none waits, or
   * the user has moved the view since it was placed (that view stands).
   */
  pendingFor(timeframe: string | null, view: TimeframeViewState): TimeframeAnchor | null {
    if (!this.anchor || this.pending === null || this.pending !== timeframe) return null;
    if (this.placed && this.moved(view)) {
      this.pending = null;
      return null;
    }
    return this.anchor;
  }

  /** The zoom `timeframe` last had (its bar width with the gap), if it has been shown. */
  zoomFor(timeframe: string | null): number | undefined {
    return timeframe === null ? undefined : this.zoom.get(timeframe);
  }

  /**
   * The view was placed. `reached`: the series holds the anchor's moment,
   * so the wait is over; otherwise older bars may still bring it.
   */
  placedAt(view: TimeframeViewState, reached: boolean): void {
    this.placed = { offset: view.offset, unit: view.barWidth + view.barSpacing };
    if (reached) this.pending = null;
  }

  /** Nothing waits: the next series opens as it would without this. */
  cancel(): void {
    this.pending = null;
    this.placed = null;
    this.anchor = null;
  }

  /** Forget the zooms too. */
  clear(): void {
    this.cancel();
    this.zoom.clear();
  }

  private moved(view: TimeframeViewState): boolean {
    if (!this.placed) return true;
    return Math.abs(view.offset - this.placed.offset) > MOVED_PX
      || Math.abs(view.barWidth + view.barSpacing - this.placed.unit) > ZOOMED_PX;
  }
}
