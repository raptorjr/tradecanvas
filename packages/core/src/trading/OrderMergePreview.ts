import type { TradingOrder, ViewportState } from '@tradecanvas/commons';
import { priceToY } from '../viewport/ScaleMapping.js';
import { inPlot } from './plot.js';

export type MergeAllowed = (source: TradingOrder, destination: TradingOrder, quantity: number) => boolean;

/** Quantize the drag preview and release to the same valid market tick.
 * Missing/invalid tick size leaves ordinary dragging unchanged. */
export function marketTickPrice(price: number, tickSize?: number): number {
  if (typeof tickSize !== 'number' || !Number.isFinite(tickSize) || tickSize <= 0 || !Number.isFinite(price)) return price;
  const index = Math.round(price / tickSize);
  if (!Number.isSafeInteger(index)) return price;
  // Remove binary floating-point noise using the tick's decimal precision,
  // including sizes expressed in scientific notation.
  const [mantissa, exponent = '0'] = String(tickSize).split('e');
  const decimals = Math.min(100, Math.max(0, (mantissa.split('.')[1]?.length ?? 0) - Number(exponent)));
  return Number((index * tickSize).toFixed(decimals));
}

/** No magnet: a merge is a unique compatible order at the rounded tick. */
export function matchingMergeOrders(source: TradingOrder, price: number, quantity: number, orders: TradingOrder[], viewport: ViewportState, tickSize?: number): TradingOrder[] {
  if (typeof tickSize !== 'number' || !Number.isFinite(tickSize) || tickSize <= 0 || !Number.isFinite(price)) return [];
  if (!source.quantitySplitDraggable || source.draggable === false || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > source.quantity) return [];
  const index = Math.round(price / tickSize);
  if (!Number.isSafeInteger(index) || !inPlot(priceToY(marketTickPrice(price, tickSize), viewport), viewport)) return [];
  const epsilon = tickSize * 1e-7;
  return orders.filter(o => o.id !== source.id && o.quantitySplitDraggable === true && o.draggable !== false
    && o.side === source.side && o.type === source.type && o.label === source.label
    && Number.isSafeInteger(o.quantity) && o.quantity > 0
    && [source, o].every(x => x.stopLoss === undefined && x.takeProfit === undefined && x.trailingStop === undefined && x.stopPrice === undefined)
    && Number.isFinite(o.price) && Math.abs(o.price - marketTickPrice(o.price, tickSize)) <= epsilon
    && Math.round(o.price / tickSize) === index && inPlot(priceToY(o.price, viewport), viewport));
}

export function mergeDestination(source: TradingOrder, price: number, quantity: number, orders: TradingOrder[], viewport: ViewportState, allowed?: MergeAllowed, tickSize?: number): TradingOrder | undefined {
  const matches = matchingMergeOrders(source, price, quantity, orders, viewport, tickSize);
  if (matches.length !== 1 || allowed && !allowed(source, matches[0], quantity)) return undefined;
  return matches[0];
}

export function mergedPreview(orders: TradingOrder[], source: TradingOrder, destination: TradingOrder, quantity: number): TradingOrder[] {
  const disabled = { draggable: false, quantityEditable: false, quantitySplitDraggable: false };
  return orders.flatMap(o => {
    if (o.id === source.id) return quantity < o.quantity ? [{ ...o, ...disabled, quantity: o.quantity - quantity }] : [];
    if (o.id === destination.id) return [{ ...o, ...disabled, quantity: o.quantity + quantity }];
    return [o];
  });
}

export function mergeBookKey(orders: TradingOrder[]): string {
  return JSON.stringify(orders.map(o => [o.id, o.side, o.type, o.label, o.price, o.quantity, o.draggable, o.quantitySplitDraggable, o.stopLoss, o.takeProfit, o.stopPrice, o.trailingStop]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))));
}
