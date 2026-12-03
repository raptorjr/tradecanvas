import type { OHLCBar, TimeFrame } from '@tradecanvas/commons';
import { timeframeBucketStart, timeframeToMs } from '@tradecanvas/commons';
import { isValidBar, sanitizeBar } from './DataManager.js';

/** An immutable, chronological OHLCV source. Times are milliseconds, cursors
 * are absolute row ordinals, not offsets into a cache. The provider must
 * supply only completed source bars through the requested clock. It may page
 * from disk or the network and must not retain the entire raw series. */
export interface ChartHistorySource {
  readonly baseTimeframe: TimeFrame;
  /** Stop at the next page boundary if accept returns false. */
  visit(from: number, through: number, accept: (bars: readonly OHLCBar[], firstIndex: number) => boolean | void): Promise<number>;
}

/** The existing Chart methods needed by the history coordinator. */
export interface ChartHistoryHost {
  setData(bars: OHLCBar[]): void;
  updateLastBar(bar: OHLCBar): void;
  appendBars(bars: OHLCBar[]): void;
  setHostReplayViewport(enabled: boolean): void;
  scrollToEnd(): void;
}

/** One active chart's source and exact display interval. Chart objects are
 * identities; multiple views may use the same source, interval and zone. */
export interface ChartHistoryView {
  readonly chart: ChartHistoryHost;
  readonly source: ChartHistorySource;
  readonly timeframe: TimeFrame;
  readonly zone?: string | null;
}

export type ChartHistoryStatus = 'loading' | 'ready' | 'error';

// One boundary per DISPLAY candle, not an additional raw-price history.
interface CandleBoundary { firstTime: number; lastTime: number; endCursor: number }
interface Entry {
  source: ChartHistorySource;
  timeframe: TimeFrame;
  zone: string | null;
  bars: OHLCBar[];
  boundaries: CandleBoundary[];
  cursor: number;
  through: number;
  revision: number;
  lastSourceTime: number;
  error?: Error;
  used: number;
}
interface Binding {
  entry: Entry;
  revision: number;
  preserve: boolean;
  scroll: boolean;
  error?: Error;
}
interface Draft {
  entry: Entry;
  cursor: number;
  lastSourceTime: number;
  patches: OHLCBar[];
  boundaries: CandleBoundary[];
}
const failure = (error: unknown): Error => error instanceof Error ? error : new Error(String(error));

/**
 * One chronological history coordinator for host-driven charts. A source
 * page is visited once per clock update, even when charts request several
 * resolutions. A series is shared by all views of its source/interval/zone.
 * Only complete source bars are used, while the current display candle may
 * still be forming. On rewind, synchronously trim unrevealed candles and
 * rebuild only a partial display candle; late reads cannot publish prices
 * from the previous clock.
 *
 * Full revealed chart histories are deliberately preserved for indicators.
 * This class owns neither execution, orders nor a clock, and never starts
 * TradeCanvas's native replay engine. Hosts own source and clock identity.
 */
export class SharedChartHistory {
  private entries: Entry[] = [];
  private bindings = new Map<ChartHistoryHost, Binding>();
  private clock = -Infinity;
  private generation = 0;
  private serial = 0;
  private floor = 0;
  private work: Promise<void> | null = null;
  private disposed = false;

  constructor(private readonly changed: () => void = () => {}, private readonly inactiveLimit = 2) {}

  get seriesCount(): number { return this.entries.length; }

  /** Auto retains only active histories. Otherwise retain at most the configured
   * number of inactive series, at or above the selected interval. */
  configure(floor: TimeFrame | 'auto'): void {
    this.floor = floor === 'auto' ? 0 : timeframeToMs(floor);
    this.prune();
  }

  status(chart: ChartHistoryHost, through = this.clock): ChartHistoryStatus {
    const b = this.bindings.get(chart);
    if (!b) return 'loading';
    if (b.error || b.entry.error) return 'error';
    return b.entry.through === through && b.revision === b.entry.revision ? 'ready' : 'loading';
  }

  /** Whether the view has a snapshot for its current source and interval. */
  hasSnapshot(chart: ChartHistoryHost): boolean {
    const b=this.bindings.get(chart);
    return !!b && b.revision>=0 && !b.error;
  }

  error(chart: ChartHistoryHost): Error | undefined {
    const b = this.bindings.get(chart);
    return b?.error ?? b?.entry.error;
  }

  /** Retry after an I/O or chart error. The last committed source cursor is
   * kept; a failed read never advances it. */
  retry(): void {
    for (const entry of this.entries) delete entry.error;
    for (const binding of this.bindings.values()) {
      if (binding.error) binding.revision = -1;
      delete binding.error;
    }
  }

  /** Reconcile the full active view set and advance to the supplied clock.
   * Call once per host update, not separately for each chart. The returned
   * promise settles once the latest requested clock and views are applied
   * or have a reported error. */
  sync(views: readonly ChartHistoryView[], through: number, scrollToEnd = false): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (!Number.isFinite(through)) return Promise.reject(new RangeError('Invalid chart history clock'));
    const rewind = through < this.clock;
    this.clock = through;
    if (rewind) {
      this.generation++;
      // Keep the verified prefix for each retained resolution. Never leave
      // any price derived from a later raw bar visible while reading.
      for (const entry of this.entries) this.trim(entry, through);
      for (const view of views) {
        const {chart,source,timeframe}=view, binding=this.bindings.get(chart);
        if (!binding) continue;
        const entry=binding.entry;
        if (entry.source!==source||entry.timeframe!==timeframe||entry.zone!==(view.zone??null)) {
          chart.setData([]);
          this.bindings.delete(chart);
          continue;
        }
        delete binding.error;
        binding.scroll=false;
        if (binding.revision!==entry.revision) {
          chart.setHostReplayViewport(true);
          try { chart.setData(entry.bars); binding.revision=entry.revision; binding.preserve=true; }
          catch (err) { binding.error=failure(err); }
        }
      }
    }
    const next = new Map<ChartHistoryHost, Binding>();
    for (const view of views) {
      const { chart, source, timeframe } = view, zone = view.zone ?? null;
      if (next.has(chart)) throw new Error('Duplicate chart history view');
      if (!(timeframeToMs(source.baseTimeframe) > 0) || !(timeframeToMs(timeframe) >= timeframeToMs(source.baseTimeframe))) {
        throw new RangeError('Chart timeframe is finer than its source');
      }
      let entry = this.entries.find(e => e.source === source && e.timeframe === timeframe && e.zone === zone);
      if (!entry) {
        entry = { source, timeframe, zone, bars: [], boundaries: [], cursor: 0, through: -Infinity, revision: 0, lastSourceTime: -Infinity, used: 0 };
        this.entries.push(entry);
      }
      entry.used = ++this.serial;
      const previous = this.bindings.get(chart);
      if (previous?.entry === entry) {
        previous.scroll ||= scrollToEnd;
        next.set(chart, previous);
      } else {
        if (previous && previous.entry.source !== source) chart.setData([]);
        next.set(chart, { entry, revision: -1, preserve: !!previous && previous.entry.source === source, scroll: scrollToEnd });
      }
    }
    const changedViews = next.size !== this.bindings.size || [...next].some(([chart,b])=>this.bindings.get(chart)!==b);
    if (changedViews) this.generation++;
    this.bindings = next;
    this.prune();
    if (!this.work && this.needsWork()) {
      const work = this.drain();
      this.work = work;
      void work.finally(() => { if (this.work === work) this.work = null; });
    }
    return this.work ?? Promise.resolve();
  }

  /** Stop accepting results from in-flight requests and release all histories. */
  dispose(): void {
    this.disposed = true;
    this.generation++;
    this.entries = [];
    this.bindings.clear();
  }

  private trim(entry: Entry, through: number): void {
    delete entry.error;
    if (entry.through<=through) return;
    const interval=timeframeToMs(entry.source.baseTimeframe);
    // Daily sources can have exchange-specific close times; do not infer
    // completeness from fixed milliseconds for them. Fall back to replay.
    let lo=0,hi=interval<86400000?entry.boundaries.length:0;
    while(lo<hi){const mid=Math.floor((lo+hi)/2);if(entry.boundaries[mid].lastTime+interval<=through)lo=mid+1;else hi=mid;}
    const removed=entry.boundaries[lo];
    if (!removed && interval<86400000) {entry.through=through;return;}
    entry.bars.length=lo;entry.boundaries.length=lo;
    const last=entry.boundaries.at(-1);
    entry.cursor=last?.endCursor??0;entry.lastSourceTime=last?.lastTime??-Infinity;
    // If the next known candle starts strictly beyond the cut there is
    // nothing to reconstruct (including exact raw-resolution rewinds).
    entry.through=interval<86400000&&removed&&removed.firstTime+interval>through?through:(last?last.lastTime+interval:-Infinity);
    entry.revision++;
  }

  private active(): Set<Entry> { return new Set([...this.bindings.values()].map(b => b.entry)); }

  private prune(): void {
    const active = this.active();
    const keep = new Set(this.entries.filter(e=>!active.has(e) && this.floor > 0 && timeframeToMs(e.timeframe)>=this.floor && !e.error && Number.isFinite(e.through))
      .sort((a,b)=>b.used-a.used).slice(0,this.inactiveLimit));
    this.entries = this.entries.filter(e=>active.has(e)||keep.has(e));
  }

  private needsWork(): boolean {
    return [...this.bindings.values()].some(b=>!b.error&&!b.entry.error&&(b.entry.through!==this.clock||b.revision!==b.entry.revision||b.scroll));
  }

  private async drain(): Promise<void> {
    // Ensure this.work is assigned before any synchronous notification.
    await Promise.resolve();
    while (!this.disposed && this.needsWork()) {
      const generation = this.generation, through = this.clock;
      const pending = [...this.active()].filter(e=>!e.error&&e.through!==through);
      const sources = new Map<ChartHistorySource, Entry[]>();
      for (const entry of pending) {
        const group = sources.get(entry.source) ?? [];
        group.push(entry);
        sources.set(entry.source,group);
      }
      await Promise.all([...sources].map(async ([source,entries])=>{
        try {
          const drafts = await this.read(source,entries,through,generation);
          if (this.disposed||generation!==this.generation||this.clock<through||!drafts) return;
          for (const draft of drafts) this.commit(draft,through);
        } catch (err) {
          if (!this.disposed&&generation===this.generation) for (const entry of entries) entry.error=failure(err);
        }
      }));
      if (this.disposed) return;
      if (generation !== this.generation || this.clock < through) continue;
      // New views can take an already-current shared series without reading
      // anything. A forward clock request meanwhile can only make this view
      // temporarily behind, never ahead.
      for (const [chart,b] of this.bindings) {
        if (b.error||b.entry.error) continue;
        try {
          if (b.revision!==b.entry.revision) {
            chart.setHostReplayViewport(b.preserve);
            try { chart.setData(b.entry.bars); } finally { chart.setHostReplayViewport(true); }
            b.revision=b.entry.revision;
            b.preserve=true;
          }
          if (b.scroll&&b.entry.through===this.clock) {chart.scrollToEnd();b.scroll=false;}
        } catch (err) { b.error=failure(err); }
      }
      this.changed();
    }
  }

  private async read(source: ChartHistorySource, entries: Entry[], through: number, generation: number): Promise<Draft[] | null> {
    const drafts: Draft[] = entries.map(entry=>({entry,cursor:entry.cursor,lastSourceTime:entry.lastSourceTime,patches:[],boundaries:[]}));
    let next=Math.min(...drafts.map(d=>d.cursor)), previous=-Infinity;
    const interval=timeframeToMs(source.baseTimeframe);
    const actual=await source.visit(next,through,(bars,firstIndex)=>{
      if (this.disposed||generation!==this.generation) return false;
      if (firstIndex!==next) throw new Error('Noncontiguous chart history source cursor');
      for (let i=0;i<bars.length;i++) {
        const bar=bars[i], at=firstIndex+i;
        if (!isValidBar(bar)||bar.time<=previous||bar.time>=through||(interval<86400000&&bar.time+interval>through)) throw new Error('Invalid or unrevealed chart history bar');
        previous=bar.time;
        const raw=sanitizeBar(bar);
        for (const draft of drafts) {
          if (at<draft.cursor) continue;
          if (at!==draft.cursor||raw.time<=draft.lastSourceTime) throw new Error('Chart history source order changed');
          this.accumulate(draft,raw,interval);
          draft.cursor++;
          draft.lastSourceTime=raw.time;
        }
      }
      next+=bars.length;
      return true;
    });
    if (this.disposed||generation!==this.generation) return null;
    if (actual!==next) throw new Error('Incomplete chart history source cursor');
    for (const draft of drafts) if (draft.cursor!==actual) throw new Error('Chart history source stopped before a committed cursor');
    return drafts;
  }

  private accumulate(draft: Draft, raw: OHLCBar, interval: number): void {
    const {entry,patches}=draft;
    const time=entry.timeframe===entry.source.baseTimeframe?raw.time:timeframeBucketStart(raw.time,entry.timeframe,{weekStartsOn:1,timeZone:entry.zone??undefined,dates:interval>=86400000});
    const last=patches[patches.length-1]??entry.bars[entry.bars.length-1];
    if (last && time<last.time) throw new Error('Nonchronological chart history bucket');
    if (last?.time===time) {
      // Only drafts are mutable. Never modify a committed shared bar.
      if (!patches.length) {
        patches.push({...last});
        draft.boundaries.push({...entry.boundaries[entry.boundaries.length-1]});
      }
      const boundary=draft.boundaries[draft.boundaries.length-1];
      boundary.lastTime=raw.time;boundary.endCursor=draft.cursor+1;
      const current=patches[patches.length-1];
      current.high=Math.max(current.high,raw.high);
      current.low=Math.min(current.low,raw.low);
      current.close=raw.close;
      current.volume=(current.volume??0)+(raw.volume??0);
    } else {patches.push({...raw,time});draft.boundaries.push({firstTime:raw.time,lastTime:raw.time,endCursor:draft.cursor+1});}
  }

  private commit(draft: Draft, through: number): void {
    const {entry,patches}=draft;
    const previous=entry.revision, last=entry.bars[entry.bars.length-1];
    const replaces=!!last&&patches[0]?.time===last.time;
    // Immutable canonical candle objects can safely be shared by chart stores.
    for (const bar of patches) Object.freeze(bar);
    if (replaces) {entry.bars[entry.bars.length-1]=patches[0];entry.boundaries[entry.boundaries.length-1]=draft.boundaries[0];}
    const appended=replaces?patches.slice(1):patches;
    for (const bar of appended) entry.bars.push(bar);
    for (let i=replaces?1:0;i<draft.boundaries.length;i++) entry.boundaries.push(draft.boundaries[i]);
    entry.cursor=draft.cursor;
    entry.lastSourceTime=draft.lastSourceTime;
    entry.through=through;
    entry.revision++;
    for (const [chart,b] of this.bindings) {
      if (b.entry!==entry||b.error||b.revision!==previous) continue;
      try {
        if (replaces) chart.updateLastBar(patches[0]);
        if (appended.length) chart.appendBars(appended);
        b.revision=entry.revision;
      } catch (err) {b.error=failure(err);}
    }
  }
}
