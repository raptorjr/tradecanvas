/**
 * Where a chart was looking: the latest bar at a distance from the right edge
 * of the plot (it moves on with new bars), or a moment in the past, centred.
 */
export type TimeframePlace = { latest: true; fromRight: number } | { latest: false; time: number };

/** The price scale a timeframe was left with: fitted to the bars, or a range of the user's. */
export type TimeframePrice = { auto: true } | { auto: false; min: number; max: number };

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
 * Where the view is: the latest bar's distance from the right edge while it
 * is on screen, otherwise the moment at the centre, read between the two bars
 * either side of it. `barDuration` (the bars' interval in their own time
 * unit) carries the time on past the last bar. Null without bars or a width.
 */
export function placeOf(
  data: ArrayLike<{ time: number }>,
  view: TimeframeViewState,
  barDuration: number,
): TimeframePlace | null {
  const unit = view.barWidth + view.barSpacing;
  const width = view.chartRect.width;
  if (data.length === 0 || !(unit > 0) || !(width > 0)) return null;
  const last = data.length - 1;
  const lastX = last * unit + view.barWidth / 2 - view.offset;
  if (lastX >= 0 && lastX <= width) return { latest: true, fromRight: width - lastX };
  const position = (view.offset + width / 2) / unit;
  const index = Math.max(0, Math.min(last, Math.floor(position)));
  const fraction = Math.max(0, Math.min(1, position - index));
  const start = data[index].time;
  const next = index < last ? data[index + 1].time : start + (Number.isFinite(barDuration) ? barDuration : 0);
  return { latest: false, time: start + fraction * (next - start) };
}

/**
 * Each timeframe's own view: its zoom and where it was looking. A timeframe
 * comes back as it was left; one not shown yet opens where the last one
 * was looking. The new timeframe's series often comes later (a stream, a
 * fetch), so the view to give it waits until then.
 */
export class TimeframeViews {
  private readonly saved = new Map<string, { unit: number; place: TimeframePlace; price: TimeframePrice }>();
  /** Where the last timeframe shown was looking, for one not shown yet. */
  private carried: TimeframePlace | null = null;
  private pending: { timeframe: string; place: TimeframePlace } | null = null;
  /** The view last placed, to tell whether the user has moved it since. */
  private placed: { offset: number; unit: number } | null = null;

  /**
   * Leaving `previous` for `next`, with `previous` at `view`, `place`
   * (null: nothing to keep, no bars) and `price`.
   */
  leave(previous: string, next: string, view: TimeframeViewState, place: TimeframePlace | null, price: TimeframePrice): void {
    // Switched again before `previous`'s series came: the screen still shows
    // the one before, which is not `previous`'s view.
    const waiting = this.pending?.timeframe === previous && this.placed === null;
    if (!waiting) {
      const unit = view.barWidth + view.barSpacing;
      if (place && unit > 0) {
        this.saved.set(previous, { unit, place, price });
        this.carried = place;
      } else {
        this.carried = null;
      }
    }
    const target = this.saved.get(next)?.place ?? this.carried;
    this.pending = target ? { timeframe: next, place: target } : null;
    this.placed = null;
  }

  /**
   * The place waiting for `timeframe`'s series. Null when none waits, or
   * the user has moved the view since it was placed (that view stands).
   */
  pendingFor(timeframe: string | null, view: TimeframeViewState): TimeframePlace | null {
    if (!this.pending || this.pending.timeframe !== timeframe) return null;
    if (this.placed && this.moved(view)) {
      this.pending = null;
      return null;
    }
    return this.pending.place;
  }

  /** The zoom `timeframe` was left at (its bar width with the gap), if it has been shown. */
  zoomFor(timeframe: string | null): number | undefined {
    return timeframe === null ? undefined : this.saved.get(timeframe)?.unit;
  }

  /**
   * The price scale `timeframe` was left with, if it has been shown. One not
   * shown yet has none: another timeframe's range of prices means nothing there.
   */
  priceFor(timeframe: string | null): TimeframePrice | undefined {
    return timeframe === null ? undefined : this.saved.get(timeframe)?.price;
  }

  /**
   * The view was placed. `reached`: the series holds the place, so the wait
   * is over; otherwise older bars may still bring it.
   */
  placedAt(view: TimeframeViewState, reached: boolean): void {
    this.placed = { offset: view.offset, unit: view.barWidth + view.barSpacing };
    if (reached) this.pending = null;
  }

  /** Forget every timeframe's view. */
  clear(): void {
    this.saved.clear();
    this.carried = null;
    this.pending = null;
    this.placed = null;
  }

  private moved(view: TimeframeViewState): boolean {
    if (!this.placed) return true;
    return Math.abs(view.offset - this.placed.offset) > MOVED_PX
      || Math.abs(view.barWidth + view.barSpacing - this.placed.unit) > ZOOMED_PX;
  }
}
