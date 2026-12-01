import type { Point } from '@tradecanvas/commons';
import { barTimeUnit } from '@tradecanvas/commons';
import { overlayScale } from '../plugins/overlayScale.js';
import type { OverlayRenderContext } from '../plugins/contracts.js';

/** One recorded execution. Time is Unix milliseconds; price is in chart coordinates. */
export interface HistoricalExecution {
  /** Recorded execution time, Unix milliseconds. */
  time: number;
  /** Actual executed price. */
  price: number;
  /** Executed side, not position direction. */
  side: 'buy' | 'sell';
  /** Filled quantity. */
  quantity: number;
  /** Whether this execution increases or reduces exposure. */
  kind: 'entry' | 'exit';
  /** Optional host-supplied execution description. */
  reason?: string;
}
/** Executions in their recorded order, belonging to one position lifecycle. */
export interface HistoricalTrade {
  /** Stable host trade identity. */
  id: string;
  /** All executions, including partial fills and reductions. */
  executions: readonly HistoricalExecution[];
}
export interface ExecutionHistoryOptions {
  /** Join consecutive executions of the same trade. Defaults to true. */
  connect?: boolean;
  /** Show quantity beside each execution. Defaults to true. */
  quantities?: boolean;
  /** Optional host time label, receiving Unix milliseconds. Useful for masked or simulated dates. */
  formatTime?: (timeMs: number) => string;
}
type IndexedFill = HistoricalExecution & { tradeId: string };
type Segment = { a: IndexedFill; b: IndexedFill };
type Hit = { x: number; y: number; fill: IndexedFill };
function lower<T>(items: readonly T[], time: number, at: (item: T) => number): number {
  let lo=0, hi=items.length;
  while(lo<hi){const mid=(lo+hi)>>>1;if(at(items[mid])<time)lo=mid+1;else hi=mid;}
  return lo;
}
/** Read-only historical executions, independent of adapters, order state and layout snapshots. */
export class ExecutionHistoryOverlay {
  private fills: IndexedFill[]=[];
  private segments: Segment[]=[];
  private segmentEnds: number[]=[];
  private options: ExecutionHistoryOptions={};
  private hits: Hit[]=[];
  private pointer: Point|null=null;

  /** Index only on replacement, not on viewport changes or playback ticks. */
  setTrades(trades: readonly HistoricalTrade[], options: ExecutionHistoryOptions={}): void {
    this.options={...options};
    this.fills=[];this.segments=[];this.segmentEnds=[];this.hits=[];
    for(const trade of trades){
      let previous: IndexedFill|undefined;
      for(const f of trade.executions){
        if(!Number.isFinite(f.time)||!Number.isFinite(f.price)||!Number.isFinite(f.quantity)||f.quantity<=0||!['buy','sell'].includes(f.side)||!['entry','exit'].includes(f.kind)) {previous=undefined;continue;}
        const fill={...f,tradeId:trade.id};
        this.fills.push(fill);
        if(previous&&previous.time<=fill.time)this.segments.push({a:previous,b:fill});
        previous=fill;
      }
    }
    this.fills.sort((a,b)=>a.time-b.time);
    this.segments.sort((a,b)=>a.a.time-b.a.time);
    let end=-Infinity;
    for(const s of this.segments){end=Math.max(end,s.b.time);this.segmentEnds.push(end);}
  }

  /** Pointer coordinates are chart-local CSS pixels. */
  setPointer(point: Point|null): boolean {
    const before=this.hitAt(this.pointer),after=this.hitAt(point);
    this.pointer=point;
    return before!==after;
  }
  private hitAt(point:Point|null): Hit|undefined {
    if(!point)return;
    let nearest:Hit|undefined,distance=11;
    for(const h of this.hits){
      const d=Math.hypot(point.x-h.x,point.y-h.y);
      if(d<distance){nearest=h;distance=d;}
    }
    return nearest;
  }
  render(ctx:CanvasRenderingContext2D,context:OverlayRenderContext,barDurationMs=0): void {
    this.hits=[];
    const {viewport,data,theme}=context;
    if(!data.length||!this.fills.length)return;
    const s=overlayScale(context),r=viewport.chartRect,unit=barTimeUnit(data);
    if(s.visible.to<s.visible.from)return;
    // Include the adjacent bar on either side. The last aggregate can contain
    // fills later than its opening timestamp; map those to that last bar.
    const from=data[Math.max(0,s.visible.from-1)].time*unit;
    const last=data[data.length-1].time*unit;
    const end=last+(barDurationMs>0?barDurationMs:1);
    const to=s.visible.to>=data.length-1?end-1:data[Math.min(data.length-1,s.visible.to+1)].time*unit;
    // Place on the containing candle, never interpolate through a market
    // closure or clamp an execution from a not-yet-loaded bar to the last one.
    const x=(f:IndexedFill)=>{
      const time=f.time/unit, index=lower(data,time,b=>b.time);
      const i=index<data.length&&data[index].time===time?index:index-1;
      if(i<0||i>=data.length)return NaN;
      const start=data[i].time*unit;
      if(f.time!==start&&(!(barDurationMs>0)||f.time>=start+barDurationMs))return NaN;
      return s.indexToX(i);
    };
    const y=(f:IndexedFill)=>s.priceToY(f.price);
    ctx.save();
    try{
      ctx.beginPath();ctx.rect(r.x,r.y,r.width,r.height);ctx.clip();
      if(this.options.connect!==false){
        ctx.strokeStyle='#ffffff';ctx.lineWidth=1;ctx.globalAlpha=.95;ctx.setLineDash([]);
        for(let i=lower(this.segmentEnds,from,v=>v);i<this.segments.length;i++){
          const {a,b}=this.segments[i];if(a.time>to)break;if(b.time<from)continue;
          if(a.time<data[0].time*unit||b.time>=end)continue;
          const ax=x(a),bx=x(b),ay=y(a),by=y(b);
          if(![ax,bx,ay,by].every(Number.isFinite))continue;
          ctx.beginPath();ctx.moveTo(ax,ay);ctx.lineTo(bx,by);ctx.strokeStyle='#252525';ctx.lineWidth=3;ctx.stroke();ctx.strokeStyle='#ffffff';ctx.lineWidth=1;ctx.stroke();
        }
        ctx.globalAlpha=1;ctx.setLineDash([]);
      }
      ctx.font='10px '+theme.font.family;ctx.textAlign='center';ctx.textBaseline='middle';
      for(let i=lower(this.fills,from,f=>f.time);i<this.fills.length;i++){
        const f=this.fills[i];if(f.time>to)break;
        const px=x(f),py=y(f);
        if(!Number.isFinite(px)||!Number.isFinite(py)||px<r.x||px>r.x+r.width||py<r.y||py>r.y+r.height)continue;
        const color='#ffffff',sign=f.side==='buy'?1:-1;
        ctx.fillStyle=color;ctx.strokeStyle=color;ctx.lineWidth=1.5;
        ctx.beginPath();ctx.arc(px,py,2,0,Math.PI*2);ctx.fill();ctx.strokeStyle='#252525';ctx.lineWidth=1;ctx.stroke();
        ctx.beginPath();ctx.moveTo(px,py+sign*3);ctx.lineTo(px-5,py+sign*10);ctx.lineTo(px+5,py+sign*10);ctx.closePath();
        ctx.strokeStyle='#252525';ctx.lineWidth=3;ctx.stroke();
        ctx.strokeStyle=color;ctx.lineWidth=1.5;
        if(f.kind==='entry')ctx.fill();else ctx.stroke();
        if(this.options.quantities!==false){ctx.strokeStyle='#252525';ctx.lineWidth=2;ctx.strokeText(String(f.quantity),px,py+sign*18);ctx.fillText(String(f.quantity),px,py+sign*18);}
        this.hits.push({x:px,y:py+sign*5,fill:f});
      }
      const hit=this.hitAt(this.pointer);
      if(hit){
        const f=hit.fill,price=viewport.formatPrice?.(f.price)??String(f.price);
        // Use the chart's own time formatter (including host masking). Never
        // fall back to a real date for a host that has concealed its timeline.
        const time=this.options.formatTime?.(f.time)??viewport.formatTime?.(f.time/unit);
        const lines=[(f.side==='buy'?'Buy ':'Sell ')+f.quantity+' @ '+price,f.reason||(f.kind==='entry'?'Entry':'Exit'),...(time?[time]:[])];
        ctx.font='11px '+theme.font.family;ctx.textAlign='left';ctx.textBaseline='middle';
        const width=Math.min(r.width,Math.max(...lines.map(t=>ctx.measureText(t).width))+16),height=lines.length*16+8;
        const left=Math.max(r.x,Math.min(hit.x+12,r.x+r.width-width)),top=Math.max(r.y,Math.min(hit.y-height-8,r.y+r.height-height));
        ctx.fillStyle=theme.background;ctx.fillRect(left,top,width,height);ctx.strokeStyle=theme.axisLine;ctx.strokeRect(left,top,width,height);
        ctx.fillStyle=theme.text;lines.forEach((t,i)=>ctx.fillText(t,left+8,top+12+i*16,width-16));
      }
    }finally{ctx.restore();}
  }
}
