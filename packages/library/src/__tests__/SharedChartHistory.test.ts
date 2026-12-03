import { describe, expect, it, vi } from 'vitest';
import type { OHLCBar } from '@tradecanvas/commons';
import { resampleBars } from '@tradecanvas/commons';
import { SharedChartHistory, type ChartHistorySource, type ChartHistoryView } from '../SharedChartHistory.js';

const first = Date.parse('2026-11-01T05:59:30Z');
const bars: OHLCBar[] = Array.from({ length: 125 }, (_, i) => ({ time: first + i * 10000, open: 100+i, high: 102+i, low: 99+i, close: 101+i, volume: i+1 }));
const end = (count: number) => first + count * 10000;
function fixture(data = bars) {
  const visit = vi.fn<ChartHistorySource['visit']>(async (from, through, accept) => {
    let next = from;
    while (next < data.length && data[next].time + 10000 <= through) {
      const start = next;
      while (next < data.length && next-start < 7 && data[next].time + 10000 <= through) next++;
      accept(data.slice(start,next),start);
    }
    return next;
  });
  return { baseTimeframe: '10s', visit } satisfies ChartHistorySource;
}
function view(source: ChartHistorySource, timeframe: ChartHistoryView['timeframe'], zone?: string) {
  let data: OHLCBar[] = [];
  const chart = {
    setData: vi.fn((next: OHLCBar[]) => { data = next.slice(); }),
    updateLastBar: vi.fn((b: OHLCBar) => { data[data.length-1]=b; }),
    appendBars: vi.fn((next: OHLCBar[]) => { data.push(...next); }),
    setHostReplayViewport: vi.fn(),
    scrollToEnd: vi.fn(),
  };
  return { source, timeframe, zone, chart, get data() { return data; } };
}
describe('SharedChartHistory', () => {
  it('visits each source once per clock for all active resolutions, sharing identical bar objects between peers', async () => {
    const source=fixture(), h=new SharedChartHistory();
    const a=view(source,'1m'),b=view(source,'1m'),c=view(source,'5m','America/New_York');
    await h.sync([a,b,c],end(41));
    expect(source.visit).toHaveBeenCalledTimes(1);
    expect(a.data).toEqual(resampleBars(bars.slice(0,41),'1m',{weekStartsOn:1}));
    expect(c.data).toEqual(resampleBars(bars.slice(0,41),'5m',{weekStartsOn:1,timeZone:'America/New_York',dates:false}));
    expect(a.data[0]).toBe(b.data[0]);
    await h.sync([a,b,c],end(100));
    expect(source.visit).toHaveBeenCalledTimes(2);
    expect(source.visit.mock.calls[1][0]).toBe(41);
    expect(a.data).toEqual(resampleBars(bars.slice(0,100),'1m',{weekStartsOn:1}));
    expect(a.chart.setData).toHaveBeenCalledTimes(1);
    expect(a.chart.appendBars).toHaveBeenCalledTimes(1);
    expect(a.data.at(-1)).toBe(b.data.at(-1));
    expect(h.status(a.chart)).toBe('ready');
  });
  it('builds a newly added resolution without reloading the settled active peers', async()=>{
    const source=fixture(),h=new SharedChartHistory(),a=view(source,'1m'),b=view(source,'10s');
    await h.sync([a],end(41));
    await h.sync([a,b],end(41));
    expect(source.visit).toHaveBeenCalledTimes(2);
    expect(a.chart.setData).toHaveBeenCalledTimes(1);
    expect(b.data).toEqual(bars.slice(0,41));
    expect(h.seriesCount).toBe(2);
    await h.sync([a],end(41));
    expect(h.seriesCount).toBe(1);
  });
  it('keeps only eligible inactive histories, catches up from the cached cursor, and rewinds all views safely',async()=>{
    const source=fixture(),h=new SharedChartHistory(),a=view(source,'1m'),b=view(source,'10s');
    h.configure('1m');
    await h.sync([a,b],end(41));
    await h.sync([b],end(80));
    expect(h.seriesCount).toBe(2);
    const c=view(source,'1m');
    await h.sync([b,c],end(80));
    expect(source.visit.mock.calls.at(-1)?.[0]).toBe(41);
    expect(c.data).toEqual(resampleBars(bars.slice(0,80),'1m',{weekStartsOn:1}));
    const rewind=h.sync([b,c],end(3));
    expect(b.data).toEqual(bars.slice(0,3));
    // Only the incomplete 1m bucket is hidden; it must not include future OHLC.
    expect(c.data).toEqual(resampleBars(bars.slice(0,3),'1m',{weekStartsOn:1}));
    await rewind;
    expect(b.data).toEqual(bars.slice(0,3));
    expect(c.data).toEqual(resampleBars(bars.slice(0,3),'1m',{weekStartsOn:1}));
    h.dispose();expect(h.seriesCount).toBe(0);
  });
  it('drops a late read after rewind or removal and never delivers future bars', async()=>{
    const source=fixture(),h=new SharedChartHistory(),a=view(source,'10s');
    let release!:()=>void;
    const gate=new Promise<void>(resolve=>{release=resolve;});
    const original=source.visit.getMockImplementation()!;
    source.visit.mockImplementationOnce(async (...args)=>{await gate;return original(...args);});
    const late=h.sync([a],end(100));
    const rewind=h.sync([a],end(2));
    expect(a.data).toEqual([]);
    release();await Promise.all([late,rewind]);
    expect(a.data).toEqual(bars.slice(0,2));
    expect(h.status(a.chart)).toBe('ready');
    await h.sync([],end(2));expect(h.seriesCount).toBe(0);
  });
  it('rejects a failed source atomically, retries, and keeps other sources independent', async()=>{
    const source=fixture(),other=fixture(),h=new SharedChartHistory(),a=view(source,'1m'),b=view(other,'1h');
    source.visit.mockImplementationOnce(async (_from,_through,accept)=>{accept(bars.slice(0,2),0);throw new Error('read failed');});
    await h.sync([a,b],end(10));
    expect(h.status(a.chart)).toBe('error');expect(a.data).toEqual([]);
    expect(h.status(b.chart)).toBe('ready');
    h.retry();await h.sync([a,b],end(10));
    expect(h.status(a.chart)).toBe('ready');
    expect(a.data).toEqual(resampleBars(bars.slice(0,10),'1m',{weekStartsOn:1}));
  });
  it('rejects noncontiguous cursors and data beyond the requested clock',async()=>{
    const source=fixture(),h=new SharedChartHistory(),a=view(source,'10s');
    source.visit.mockImplementationOnce(async (_from,_through,accept)=>{accept(bars.slice(0,2),1);return 3;});
    await h.sync([a],end(2));expect(h.status(a.chart)).toBe('error');
    h.retry();source.visit.mockImplementationOnce(async (_from,_through,accept)=>{accept(bars.slice(0,5),0);return 5;});
    await h.sync([a],end(2));expect(h.status(a.chart)).toBe('error');expect(a.data).toEqual([]);
  });
});

it('rewind retains the safe prefix, rebuilds only a partial bucket, and never resets an established viewport',async()=>{
 const source=fixture(),h=new SharedChartHistory(),a=view(source,'1m'),b=view(source,'10s');
 await h.sync([a,b],end(100));
 const earlier=a.data[0],rawEarlier=b.data[0];
 source.visit.mockClear();a.chart.setData.mockClear();b.chart.setData.mockClear();
 const rewind=h.sync([a,b],end(94));
 expect(b.data).toEqual(bars.slice(0,94));
 expect(a.data.length).toBeGreaterThan(1);
 expect(a.data[0]).toBe(earlier);expect(b.data[0]).toBe(rawEarlier);
 expect(a.data.every(bar=>bar.time<end(94))).toBe(true);
 expect(a.chart.setHostReplayViewport).toHaveBeenLastCalledWith(true);
 await rewind;
 expect(a.data).toEqual(resampleBars(bars.slice(0,94),'1m',{weekStartsOn:1}));
 expect(b.data).toEqual(bars.slice(0,94));
 expect(source.visit.mock.calls.every(call=>call[0]>80)).toBe(true);
 expect(b.chart.setData).toHaveBeenCalledTimes(1);
 expect(a.chart.setData.mock.calls.every(call=>call[0].length>0)).toBe(true);
 await h.sync([a,b],end(99));
 expect(a.data).toEqual(resampleBars(bars.slice(0,99),'1m',{weekStartsOn:1}));
 expect(b.data).toEqual(bars.slice(0,99));
});
