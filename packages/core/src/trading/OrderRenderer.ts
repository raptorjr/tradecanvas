import type { TradingOrder, TradingConfig, ViewportState, Theme } from '@tradecanvas/commons';
import { priceToY } from '../viewport/ScaleMapping.js';
import { UI_ICONS, priceTagText } from '@tradecanvas/commons';
import type { LineButton } from './lineButtons.js';
import { inPlot, levelLine } from './plot.js';
import { amountAt, amountDecimals, buildPositionLabelContext, formatAmount } from './positionFormat.js';
import { drawAxisBadge, drawTags, type AxisBadge, type TagCell, type TradingTag } from './tradingTags.js';

export interface DragState {
  orderId: string;
  sourceType: 'order' | 'stopLoss' | 'takeProfit';
  startPrice: number;
  currentPrice: number;
  /** A stop or a target the position had not got, being added. */
  created?: boolean;
}

/** A working order's line: long dashes. Its stop's and target's: dots, as prices it only brings. */
const ORDER_DASH = [6, 4];
const PLANNED_DASH = [2, 3];
/** Where a dragged order was: dotted and faint. */
const GHOST_DASH = [2, 4];
const GHOST_ALPHA = 0.3;

/** The words for an order's kind ("Buy limit", "Sell stop limit"), or its own label's for a stop or a target. */
export function orderKindText(order: Pick<TradingOrder, 'side' | 'type' | 'label'>): string {
  if (order.label === 'SL' || order.label === 'TP') return order.label;
  const kind = order.label ? order.label.toLowerCase() : order.type === 'stopLimit' ? 'stop limit' : order.type;
  return `${order.side === 'buy' ? 'Buy' : 'Sell'} ${kind}`;
}

function colorsOf(config: TradingConfig): { buy: string; sell: string; profit: string; loss: string } {
  return {
    buy: config.orderColors?.buy ?? '#1fa874',
    sell: config.orderColors?.sell ?? '#e8505b',
    profit: config.positionColors?.profit ?? '#1fa874',
    loss: config.positionColors?.loss ?? '#e8505b',
  };
}

/** Whether `order` is the one being dragged. */
function isDragged(order: TradingOrder, dragState: DragState | null): boolean {
  return dragState?.orderId === order.id && dragState.sourceType === 'order';
}

/** Where an order is drawn: where it is being dragged to, else its price. */
function priceOf(order: TradingOrder, dragState: DragState | null): number {
  return isDragged(order, dragState) ? dragState!.currentPrice : order.price;
}

/** The stop or target being dragged out of `order`. */
function draggedOut(order: TradingOrder, dragState: DragState | null): 'stopLoss' | 'takeProfit' | null {
  return dragState?.created === true && dragState.orderId === order.id && dragState.sourceType !== 'order' ? dragState.sourceType : null;
}

/** What an order's stop or target is drawn at: where it is being dragged to, else its own. */
function plannedPrice(order: TradingOrder, which: 'stopLoss' | 'takeProfit', dragState: DragState | null): number | undefined {
  return draggedOut(order, dragState) === which ? dragState!.currentPrice : order[which];
}

function orderColor(order: TradingOrder, price: number, config: TradingConfig, colors: ReturnType<typeof colorsOf>): string {
  return config.orderColor?.(order, price) ?? (order.side === 'buy' ? colors.buy : colors.sell);
}

export class OrderRenderer {
  /** The lines and their tags, the tags laid out among themselves. */
  render(
    ctx: CanvasRenderingContext2D,
    orders: TradingOrder[],
    viewport: ViewportState,
    theme: Theme,
    config: TradingConfig,
    dragState: DragState | null,
    buttons: LineButton[] = [],
  ): void {
    this.renderLines(ctx, orders, viewport, config, dragState);
    drawTags(ctx, this.tags(orders, viewport, config, dragState), viewport, theme, buttons, [], 0, [], config.tagSide);
  }

  /** Each order's line (and, while it is dragged, a ghost where it was), and its stop's and target's. */
  renderLines(
    ctx: CanvasRenderingContext2D,
    orders: TradingOrder[],
    viewport: ViewportState,
    config: TradingConfig,
    dragState: DragState | null,
  ): void {
    const colors = colorsOf(config);
    for (const order of orders) {
      const y = priceToY(priceOf(order, dragState), viewport);
      const color = orderColor(order, priceOf(order, dragState), config, colors);
      if (inPlot(y, viewport)) levelLine(ctx, viewport, y, color, ORDER_DASH);
      if (isDragged(order, dragState)) {
        ctx.globalAlpha = GHOST_ALPHA;
        levelLine(ctx, viewport, priceToY(dragState!.startPrice, viewport), color, GHOST_DASH);
        ctx.globalAlpha = 1;
      }
      for (const [price, stopColor] of [[plannedPrice(order, 'stopLoss', dragState), colors.loss], [plannedPrice(order, 'takeProfit', dragState), colors.profit]] as const) {
        const stopY = price === undefined ? NaN : priceToY(price, viewport);
        if (inPlot(stopY, viewport)) levelLine(ctx, viewport, stopY, stopColor, PLANNED_DASH);
      }
    }
  }

  /**
   * Each order's tag: its quantity, its side and kind, and a × that cancels
   * it; a tag on its stop and its target saying what they would make.
   */
  tags(orders: TradingOrder[], viewport: ViewportState, config: TradingConfig, dragState: DragState | null, selection?: { orderId: string; quantity: number }, mergeId?: string, floatingOrder?: TradingOrder): TradingTag[] {
    const colors = colorsOf(config);
    const tags: TradingTag[] = [];
    for (const order of orders) {
      const price = priceOf(order, dragState);
      const y = priceToY(price, viewport);
      if (inPlot(y, viewport)) {
        const cells: TagCell[] = [
          {
            kind: 'stamp',
            text: selection?.orderId === order.id ? `${selection.quantity}/${order.quantity}` : String(order.quantity),
            ...((order.quantityEditable === true || (order.quantitySplitDraggable === true && Number.isSafeInteger(order.quantity) && order.quantity > 0)) && order.draggable !== false && !isDragged(order, dragState)
              ? { action: { type: 'editOrderQuantity' as const, orderId: order.id, quantity: order.quantity, price: order.price } }
              : {}),
          },
          { kind: 'text', text: order.id === mergeId ? 'Merge · ' + orderKindText(order) : orderKindText(order) },
        ];
        const detail = config.orderDetailLabel?.(order, price);
        if (detail) cells.push({ kind: 'text', text: detail });
        if (config.lineButtons?.cancel !== false && !isDragged(order, dragState) && order !== floatingOrder) {
          for (const which of order.addStops ?? []) {
            if (draggedOut(order, dragState) === which) continue;
            cells.push({
              kind: 'button',
              text: which === 'stopLoss' ? 'SL' : 'TP',
              color: which === 'stopLoss' ? colors.loss : colors.profit,
              action: { type: 'addOrderStop', orderId: order.id, which },
            });
          }
        }
        if (config.lineButtons?.cancel !== false && !isDragged(order, dragState)) {
          cells.push({ kind: 'button', icon: UI_ICONS.x, action: { type: 'cancelOrder', orderId: order.id } });
        }
        const floating = order === floatingOrder;
        const grab = order.draggable === false || floating ? undefined : { kind: 'order' as const, orderId: order.id };
        tags.push({ y, color: orderColor(order, price, config, colors), cells, grab, ...(floating ? { floating: true } : {}) });
      }
      for (const which of ['stopLoss', 'takeProfit'] as const) {
        const stop = plannedPrice(order, which, dragState);
        const stopY = stop === undefined ? NaN : priceToY(stop, viewport);
        if (stop === undefined || !inPlot(stopY, viewport)) continue;
        const amount = amountAt(order.side, price, order.quantity, stop);
        // Dragged out by a host that writes its own amounts: the same words as on a position's.
        const amountText = draggedOut(order, dragState) === which && config.protectiveAmountLabel
          ? config.protectiveAmountLabel(buildPositionLabelContext({ id: order.id, side: order.side, entryPrice: price, quantity: order.quantity }, stop, config.pricePrecision ?? 2,
            (p) => priceTagText(p, viewport, config.pricePrecision), viewport.numberLocale))
          : formatAmount(amount, amountDecimals(amount, price, config.pricePrecision), viewport.numberLocale);
        tags.push({
          y: stopY,
          color: which === 'stopLoss' ? colors.loss : colors.profit,
          cells: [
            // A stop that will follow the price once the order fills says so: TSL.
            { kind: 'stamp', text: which === 'takeProfit' ? 'TP' : typeof order.trailingStop === 'number' && order.trailingStop > 0 ? 'TSL' : 'SL' },
            { kind: 'text', text: amountText, color: amount >= 0 ? colors.profit : colors.loss },
          ],
        });
      }
    }
    return tags;
  }

  /**
   * Each order's price on the price axis, written as the axis writes it.
   * Called after the price axis so they paint over its labels.
   */
  renderAxisBadges(
    ctx: CanvasRenderingContext2D,
    orders: TradingOrder[],
    viewport: ViewportState,
    theme: Theme,
    config: TradingConfig,
    dragState: DragState | null,
  ): void {
    for (const badge of this.axisBadges(orders, viewport, config, dragState)) {
      drawAxisBadge(ctx, badge.y, badge.text, badge.color, viewport, theme);
    }
  }

  /** The price each order puts on the axis (on the plot): where it is being dragged to, else its own. */
  axisBadges(orders: TradingOrder[], viewport: ViewportState, config: TradingConfig, dragState: DragState | null): AxisBadge[] {
    const colors = colorsOf(config);
    const badges: AxisBadge[] = [];
    for (const order of orders) {
      const price = priceOf(order, dragState);
      const y = priceToY(price, viewport);
      if (inPlot(y, viewport)) badges.push({ y, text: priceTagText(price, viewport, config.pricePrecision), color: orderColor(order, price, config, colors) });
    }
    return badges;
  }

  hitTest(
    y: number,
    orders: TradingOrder[],
    viewport: ViewportState,
    tolerance: number,
  ): TradingOrder | null {
    for (const order of orders) {
      if (order.draggable === false) continue;
      const orderY = priceToY(order.price, viewport);
      if (Math.abs(y - orderY) <= tolerance) return order;
    }
    return null;
  }
}
