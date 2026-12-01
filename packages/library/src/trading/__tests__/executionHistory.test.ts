import { describe, expect, it, vi } from 'vitest';
import { ExecutionHistoryOverlay, type HistoricalTrade } from '../ExecutionHistoryOverlay.js';
import { DARK_THEME, type ViewportState } from '@tradecanvas/commons';
const start=1_800_000_000_000;
const data=Array.from({length:10},(_,i)=>({time:start+i*60_000,open:100,high:110,low:90,close:102,volume:1}));
const viewport:ViewportState={visibleRange:{from:3,to:6},chartRect:{x:0,y:0,width:40,height:100},priceRange:{min:90,max:110},barWidth:8,barSpacing:2,offset:30,formatPrice:p=>p.toFixed(2)};
function canvas(){
 const calls={arc:vi.fn(),fillText:vi.fn(),stroke:vi.fn(),moveTo:vi.fn(),lineTo:vi.fn()};
 const ctx={...calls,save:vi.fn(),restore:vi.fn(),beginPath:vi.fn(),rect:vi.fn(),clip:vi.fn(),setLineDash:vi.fn(),closePath:vi.fn(),fill:vi.fn(),strokeText:vi.fn(),strokeRect:vi.fn(),fillRect:vi.fn(),measureText:vi.fn(()=>({width:45}))} as unknown as CanvasRenderingContext2D;
 return {ctx,calls};
}
const trade:HistoricalTrade={id:'a',executions:[{time:start+60_000,price:100,quantity:1,side:'buy',kind:'entry'},{time:start+3*60_000+15_000,price:102,quantity:2,side:'buy',kind:'entry'},{time:start+5*60_000,price:104,quantity:1,side:'sell',kind:'exit',reason:'Partial exit'},{time:start+6*60_000,price:106,quantity:2,side:'sell',kind:'exit'}]};
describe('historical execution overlay',()=>{
 it('draws only visible fills at recorded prices and containing candles, connecting the same trade',()=>{
  const overlay=new ExecutionHistoryOverlay(),{ctx,calls}=canvas();
  overlay.setTrades([trade]);
  overlay.render(ctx,{viewport,data,theme:DARK_THEME},60_000);
  expect(calls.arc.mock.calls.map(c=>c.slice(0,2).map(Math.round))).toEqual([[4,40],[24,30],[34,20]]);
  expect(calls.fillText).toHaveBeenCalledWith('2',4,58);
  expect(calls.moveTo).toHaveBeenCalledWith(-16,50);
  expect(calls.lineTo).toHaveBeenCalledWith(4,40);
 });
 it('keeps masked hover labels, respects toggles, and never draws not-yet-loaded fills',()=>{
  const overlay=new ExecutionHistoryOverlay(),{ctx,calls}=canvas();
  overlay.setTrades([trade],{connect:false,quantities:false,formatTime:()=> 'Day 04 · 09:30'});
  overlay.render(ctx,{viewport,data:data.slice(0,5),theme:DARK_THEME},60_000);
  expect(calls.arc).toHaveBeenCalledTimes(1);expect(calls.fillText).not.toHaveBeenCalled();
  expect(overlay.setPointer({x:4,y:45})).toBe(true);
  overlay.render(ctx,{viewport,data:data.slice(0,5),theme:DARK_THEME},60_000);
  expect(calls.fillText.mock.calls.some(c=>c[0]==='Buy 2 @ 102.00')).toBe(true);
  expect(calls.fillText.mock.calls.some(c=>c[0]==='Day 04 · 09:30')).toBe(true);
  expect(overlay.setPointer(null)).toBe(true);
  overlay.setTrades([]);calls.arc.mockClear();overlay.render(ctx,{viewport,data,theme:DARK_THEME},60_000);
  expect(calls.arc).not.toHaveBeenCalled();
 });
 it('does not silently cap the history at one thousand fills',()=>{
  const overlay=new ExecutionHistoryOverlay(),{ctx,calls}=canvas();
  overlay.setTrades([{id:'many',executions:Array.from({length:1500},()=>({time:start+180_000,price:100,side:'buy' as const,kind:'entry' as const,quantity:1}))}],{connect:false,quantities:false});
  overlay.render(ctx,{viewport,data,theme:DARK_THEME},60_000);
  expect(calls.arc).toHaveBeenCalledTimes(1500);
 });
});
