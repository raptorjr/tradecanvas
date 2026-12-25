import { describe, it, expect, beforeEach } from 'vitest';
import type { FillEvent, Theme } from '@tradecanvas/commons';
import { DARK_THEME } from '@tradecanvas/commons';
import { TradingManager } from '../TradingManager.js';
import { renderFillMarks, fillBarTime } from '../fillMarks.js';
import { recordingCtx, unitViewport } from '../../drawings/__tests__/fixtures.js';

const theme = DARK_THEME as Theme;
let manager: TradingManager;
let events: { event: string; data: unknown }[];

beforeEach(() => {
  manager = new TradingManager();
  events = [];
  manager.setEventCallback((event, data) => events.push({ event, data }));
  manager.setOrders([{ id: 'o1', side: 'buy', type: 'limit', price: 30, quantity: 1 }]);
  manager.setPositions([{ id: 'p1', side: 'buy', entryPrice: 60, quantity: 2, stopLoss: 50, takeProfit: 80 }]);
  manager.setCurrentPrice(70);
  manager.render(recordingCtx().ctx, unitViewport, theme);
});

/** Where the button for `action` was drawn (its centre). */
function buttonCentre(type: string, extra: Record<string, unknown> = {}): { x: number; y: number } {
  const buttons = (manager as unknown as { buttons: { x: number; y: number; size: number; action: Record<string, unknown> }[] }).buttons;
  const b = buttons.find((x) => x.action.type === type && Object.entries(extra).every(([k, v]) => x.action[k] === v))!;
  return { x: b.x + b.size / 2, y: b.y + b.size / 2 };
}

/** Press and release over the same point. */
function click(at: { x: number; y: number }): void {
  manager.onPointerDown(at, unitViewport);
  manager.onPointerUp(at);
}

describe('TradingManager buttons on the lines', () => {
  it('cancels an order with the × on its line, on release', () => {
    const at = buttonCentre('cancelOrder');
    expect(manager.isOverButton(at)).toBe(true);
    expect(manager.onPointerDown(at, unitViewport)).toBe(true);
    expect(events).toEqual([]);
    expect(manager.onPointerUp(at)).toBe(true);
    expect(events).toEqual([{ event: 'orderCancel', data: { orderId: 'o1' } }]);
  });

  it('does nothing when the press slides off the button or leaves the chart', () => {
    const at = buttonCentre('closePosition');
    manager.onPointerDown(at, unitViewport);
    expect(manager.onPointerMove({ x: at.x, y: at.y + 40 }, unitViewport)).toBe(true); // no pan meanwhile
    manager.onPointerUp({ x: at.x, y: at.y + 40 });
    manager.onPointerDown(at, unitViewport);
    manager.onPointerUp();
    expect(events).toEqual([]);
  });

  it('closes and reverses a position', () => {
    click(buttonCentre('closePosition'));
    click(buttonCentre('reversePosition'));
    expect(events).toEqual([
      { event: 'positionClose', data: { positionId: 'p1' } },
      { event: 'positionReverse', data: { positionId: 'p1' } },
    ]);
  });

  it('removes a stop-loss or a take-profit, before the line would be dragged', () => {
    click(buttonCentre('removeStop', { which: 'stopLoss' }));
    expect(events).toEqual([{ event: 'positionModify', data: { positionId: 'p1', stopLoss: null } }]);
  });

  it('offers no buttons on a position line scrolled out of the plot', () => {
    manager.setPositions([{ id: 'p2', side: 'buy', entryPrice: 500, quantity: 1, stopLoss: -50 }]);
    manager.render(recordingCtx().ctx, unitViewport, theme);
    const buttons = (manager as unknown as { buttons: { action: { type: string; positionId?: string } }[] }).buttons;
    expect(buttons.filter((b) => b.action.positionId === 'p2')).toEqual([]);
  });

  it('draws no buttons that are switched off', () => {
    manager.setConfig({ lineButtons: { cancel: false, close: false, reverse: false, removeStops: false, trailStop: false } });
    manager.render(recordingCtx().ctx, unitViewport, theme);
    expect(manager.isOverButton({ x: 40, y: 70 })).toBe(false);
    expect((manager as unknown as { buttons: unknown[] }).buttons).toEqual([]);
  });
});

describe('fill marks', () => {
  const fill = (over: Partial<FillEvent>): FillEvent => ({ orderId: 'o', side: 'buy', price: 50, quantity: 1, time: 10, ...over });

  it('puts a buy under its price and a sell over it, solid when it opened and hollow when it closed', () => {
    const { ctx, calls } = recordingCtx();
    renderFillMarks(ctx, [fill({}), fill({ side: 'sell', reason: 'close' })], unitViewport, {} as never);
    expect(calls.filter((c) => c.name === 'fill')).toHaveLength(1);
    expect(calls.filter((c) => c.name === 'stroke')).toHaveLength(1);
    const tips = calls.filter((c) => c.name === 'moveTo').map((c) => c.args[1]);
    expect(tips).toEqual([52, 48]); // price 50 is y 50: a buy's tip below, a sell's above
  });

  it('reads a fill on the bars’ clock (seconds or milliseconds)', () => {
    const seconds = { ...unitViewport, data: [{ time: 1_700_000_000 }] };
    expect(fillBarTime(1_700_000_000_000, seconds)).toBe(1_700_000_000);
    const millis = { ...unitViewport, data: [{ time: 1_700_000_000_000 }] };
    expect(fillBarTime(1_700_000_000_000, millis)).toBe(1_700_000_000_000);
  });

  it('keeps the latest fills', () => {
    for (let i = 0; i < 1005; i++) manager.addFill(fill({ time: i }));
    const fills = manager.getFills();
    expect(fills).toHaveLength(1000);
    expect(fills[0].time).toBe(5);
  });
});

describe('TradingManager — a press called off (the browser took the touch back)', () => {
  it('puts a dragged order line back and reports nothing', () => {
    // The order at 30 is at y 70.
    expect(manager.onPointerDown({ x: 500, y: 70 }, unitViewport)).toBe(true);
    manager.onPointerMove({ x: 500, y: 40 }, unitViewport);
    expect(manager.cancelPointer()).toBe(true);
    expect(manager.onPointerUp({ x: 500, y: 40 })).toBe(false);
    expect(events).toEqual([]);
  });

  it('puts a bracket handle back where the press found it', () => {
    manager.startBracket('buy', 50);
    const before = (manager as unknown as { bracket: { getDraft(): unknown } }).bracket.getDraft();
    expect(manager.onPointerDown({ x: 500, y: 50 }, unitViewport)).toBe(true);
    manager.onPointerMove({ x: 500, y: 20 }, unitViewport);
    manager.cancelPointer();
    expect((manager as unknown as { bracket: { getDraft(): unknown } }).bracket.getDraft()).toEqual(before);
  });

  it('lets a pressed button go without running it', () => {
    const at = buttonCentre('cancelOrder');
    manager.onPointerDown(at, unitViewport);
    manager.cancelPointer();
    manager.onPointerUp(at);
    expect(events).toEqual([]);
  });

  it('is false with nothing pressed', () => {
    expect(manager.cancelPointer()).toBe(false);
  });
});

describe('TradingManager: the trail button on a stop-loss', () => {
  it('asks for the stop to trail at its distance from the price now', () => {
    // Price 70, stop 50.
    click(buttonCentre('trailStop'));
    expect(events).toEqual([{ event: 'positionModify', data: { positionId: 'p1', trailingStop: 20 } }]);
  });

  it('asks for the trail to end on a stop that is trailing, and stamps it TSL', () => {
    manager.setPositions([{ id: 'p1', side: 'buy', entryPrice: 60, quantity: 2, stopLoss: 50, takeProfit: 80, trailingStop: 20 }]);
    const { ctx, texts } = recordingCtx();
    manager.render(ctx, unitViewport, theme);
    expect(texts).toContain('TSL');
    expect(texts).not.toContain('SL');
    click(buttonCentre('trailStop'));
    expect(events).toEqual([{ event: 'positionModify', data: { positionId: 'p1', trailingStop: null } }]);
  });

  it('reads a broker’s 0 for "no trail" as none: SL, and a button that starts one', () => {
    manager.setPositions([{ id: 'p1', side: 'buy', entryPrice: 60, quantity: 2, stopLoss: 50, trailingStop: 0 }]);
    const { ctx, texts } = recordingCtx();
    manager.render(ctx, unitViewport, theme);
    expect(texts).toContain('SL');
    click(buttonCentre('trailStop'));
    expect(events).toEqual([{ event: 'positionModify', data: { positionId: 'p1', trailingStop: 20 } }]);
  });

  it('is not on a take-profit, on a stop the price is past, or when switched off', () => {
    const count = () => (manager as unknown as { buttons: { action: { type: string } }[] }).buttons.filter((b) => b.action.type === 'trailStop').length;
    expect(count()).toBe(1);
    // The price under a long's stop: no distance to trail at.
    manager.setCurrentPrice(45);
    manager.render(recordingCtx().ctx, unitViewport, theme);
    expect(count()).toBe(0);
    manager.setCurrentPrice(70);
    manager.setConfig({ lineButtons: { trailStop: false } });
    manager.render(recordingCtx().ctx, unitViewport, theme);
    expect(count()).toBe(0);
  });
});

describe('TradingManager: a trail that shows it is on', () => {
  const cells = () => (manager as unknown as { positionRenderer: { tags(...a: unknown[]): { cells: { kind: string; action?: { type: string }; active?: boolean }[] }[] } })
    .positionRenderer.tags((manager as unknown as { positions: unknown[] }).positions, 70, unitViewport, (manager as unknown as { config: unknown }).config)
    .flatMap((tag) => tag.cells).filter((cell) => cell.action?.type === 'trailStop');

  it('marks the trail button of a trailing stop, and not of one that is not', () => {
    expect(cells().map((c) => c.active)).toEqual([false]);
    manager.setPositions([{ id: 'p1', side: 'buy', entryPrice: 60, quantity: 2, stopLoss: 50, trailingStop: 20 }]);
    expect(cells().map((c) => c.active)).toEqual([true]);
  });

  it('stamps a waiting order\u2019s trailing stop TSL', () => {
    manager.setPositions([]);
    manager.setOrders([{ id: 'o1', side: 'buy', type: 'limit', price: 60, quantity: 1, stopLoss: 50, trailingStop: 10 }]);
    const { ctx, texts } = recordingCtx();
    manager.render(ctx, unitViewport, theme);
    expect(texts).toContain('TSL');
    expect(texts).not.toContain('SL');
  });
});

describe('TradingManager: adding a stop-loss or a take-profit to a position without one', () => {
  beforeEach(() => {
    manager.setOrders([]);
    manager.setPositions([{ id: 'p1', side: 'buy', entryPrice: 60, quantity: 2 }]);
    manager.setCurrentPrice(60);
    manager.render(recordingCtx().ctx, unitViewport, theme);
  });

  const addButtons = () => (manager as unknown as { buttons: { action: { type: string; which?: string } }[] }).buttons
    .filter((b) => b.action.type === 'addStop').map((b) => b.action.which);

  it('puts an SL and a TP button on the entry’s tag, only for what is missing', () => {
    expect(addButtons()).toEqual(['stopLoss', 'takeProfit']);
    manager.setPositions([{ id: 'p1', side: 'buy', entryPrice: 60, quantity: 2, stopLoss: 50 }]);
    manager.render(recordingCtx().ctx, unitViewport, theme);
    expect(addButtons()).toEqual(['takeProfit']);
  });

  it('does not create a protective level on a click without a drag', () => {
    click(buttonCentre('addStop', { which: 'stopLoss' }));
    click(buttonCentre('addStop', { which: 'takeProfit' }));
    expect(events).toEqual([]);
  });

  it('drags the target directly from the entry line', () => {
    const at = buttonCentre('addStop', { which: 'takeProfit' });
    expect(manager.onPointerDown(at, unitViewport)).toBe(true);
    // The target starts at entry 60; 10 px up on this chart is 10 higher.
    expect(manager.onPointerMove({ x: at.x, y: at.y - 10 }, unitViewport)).toBe(true);
    expect(manager.onPointerUp({ x: at.x, y: at.y - 10 })).toBe(true);
    expect(events).toHaveLength(1);
    expect((events[0].data as { positionId: string; takeProfit: number })).toEqual({ positionId: 'p1', takeProfit: expect.closeTo(70, 5) });
  });

  it('draws the line being set while it is dragged, with the stop’s tag, and no SL button meanwhile', () => {
    const at = buttonCentre('addStop', { which: 'stopLoss' });
    manager.onPointerDown(at, unitViewport);
    manager.onPointerMove({ x: at.x, y: at.y + 10 }, unitViewport);
    const { ctx, texts } = recordingCtx();
    manager.render(ctx, unitViewport, theme);
    expect(texts).toContain('SL');
    expect(addButtons()).toEqual(['takeProfit']);
  });

  it('sets nothing when the press is called off', () => {
    manager.onPointerDown(buttonCentre('addStop', { which: 'stopLoss' }), unitViewport);
    expect(manager.cancelPointer()).toBe(true);
    expect(events).toEqual([]);
  });

  it('has no such buttons when they are switched off', () => {
    manager.setConfig({ lineButtons: { addStops: false } });
    manager.render(recordingCtx().ctx, unitViewport, theme);
    expect(addButtons()).toEqual([]);
  });
});

describe('TradingManager: a stop added on the chart, after review', () => {
  // 50 px a unit: a 1% stop is far more than a tag's height.
  const zoomed = { ...unitViewport, priceRange: { min: 99, max: 101 } };
  const addButton = (which: string) => (manager as unknown as { buttons: { x: number; y: number; size: number; action: { type: string; which?: string; price?: number } }[] }).buttons
    .find((b) => b.action.type === 'addStop' && b.action.which === which);

  beforeEach(() => {
    manager.setOrders([]);
    manager.setPositions([{ id: 'p1', side: 'buy', entryPrice: 99.6, quantity: 1 }]);
    manager.setCurrentPrice(99.6);
    manager.render(recordingCtx().ctx, zoomed, theme);
  });

  it('starts SL and TP at the entry and follows a small drag even with a tightly zoomed plot', () => {
    for (const which of ['stopLoss', 'takeProfit'] as const) {
      const b = addButton(which)!;
      expect(b.action.price).toBeCloseTo(99.6);
      const at = { x: b.x + 2, y: b.y + 2 };
      const end = { x: at.x, y: at.y + (which === 'stopLoss' ? 10 : -10) };
      expect(manager.onPointerDown(at, zoomed)).toBe(true);
      expect(events).toHaveLength(which === 'stopLoss' ? 0 : 1);
      manager.onPointerMove(end, zoomed);
      manager.onPointerUp(end);
      expect(events[events.length - 1]).toEqual({ event: 'positionModify', data: {
        positionId: 'p1', [which]: expect.closeTo(which === 'stopLoss' ? 99.4 : 99.8, 5),
      } });
      manager.render(recordingCtx().ctx, zoomed, theme);
    }
  });

  it('keeps both drag handles available when the market moves away from entry', () => {
    manager.setCurrentPrice(99.1);
    manager.render(recordingCtx().ctx, zoomed, theme);
    expect(addButton('stopLoss')).toBeDefined();
    expect(addButton('takeProfit')).toBeDefined();
  });

  it('sends nothing for a position gone, or given that stop, while it was dragged', () => {
    const press = () => {
      const b = addButton('stopLoss')!;
      manager.onPointerDown({ x: b.x + 2, y: b.y + 2 }, zoomed);
    };
    press();
    manager.setPositions([]);
    manager.onPointerUp({ x: 0, y: 0 });
    manager.setPositions([{ id: 'p1', side: 'buy', entryPrice: 99.6, quantity: 1 }]);
    manager.render(recordingCtx().ctx, zoomed, theme);
    press();
    manager.setPositions([{ id: 'p1', side: 'buy', entryPrice: 99.6, quantity: 1, stopLoss: 99.3 }]);
    manager.onPointerUp({ x: 0, y: 0 });
    expect(events).toEqual([]);
  });
});

describe('TradingManager: positions and orders hidden or locked', () => {
  const buttonsNow = () => (manager as unknown as { buttons: { action: { type: string } }[] }).buttons.map((b) => b.action.type);

  it('draws none of them while hidden, and they take no press; a bracket being placed still shows', () => {
    manager.setHidden(true);
    expect(manager.isHidden()).toBe(true);
    const { ctx, texts } = recordingCtx();
    manager.render(ctx, unitViewport, theme);
    expect(buttonsNow()).toEqual([]);
    expect(texts).toEqual([]);
    expect(manager.axisBadgeLines(unitViewport)).toEqual([]);
    // A bracket being placed: its entry, stop and target, and nothing of the position or the order.
    manager.startBracket('buy', 40);
    expect(manager.axisBadgeLines(unitViewport)).toHaveLength(3);
    manager.cancelBracket();
    // The order line at 30 (y 70) is not there to drag.
    expect(manager.onPointerDown({ x: 400, y: 70 }, unitViewport)).toBe(false);
    expect(manager.isOverDraggableLine({ x: 400, y: 70 }, unitViewport)).toBe(false);
    manager.setHidden(false);
    manager.render(recordingCtx().ctx, unitViewport, theme);
    expect(buttonsNow()).toContain('cancelOrder');
  });

  it('lets none of their lines or tags be dragged while locked, but keeps their buttons', () => {
    manager.setLocked(true);
    expect(manager.isLocked()).toBe(true);
    manager.render(recordingCtx().ctx, unitViewport, theme);
    expect(manager.onPointerDown({ x: 400, y: 70 }, unitViewport)).toBe(false);
    expect(manager.isOverDraggableLine({ x: 400, y: 70 }, unitViewport)).toBe(false);
    click(buttonCentre('cancelOrder'));
    expect(events).toEqual([{ event: 'orderCancel', data: { orderId: 'o1' } }]);
  });

  it('says a locked line’s tag cannot be dragged, as its line cannot', () => {
    manager.setLocked(true);
    manager.render(recordingCtx().ctx, unitViewport, theme);
    const tag = (manager as unknown as { tagBoxes: { x: number; y: number; width: number; height: number }[] }).tagBoxes[0];
    expect(tag).toBeDefined();
    expect(manager.isOverDraggableLine({ x: tag.x + 2, y: tag.y + tag.height / 2 }, unitViewport)).toBe(false);
  });

  it('offers no SL or TP to drag out while locked', () => {
    manager.setPositions([{ id: 'p1', side: 'buy', entryPrice: 60, quantity: 2 }]);
    manager.setLocked(true);
    manager.render(recordingCtx().ctx, unitViewport, theme);
    expect(buttonsNow()).not.toContain('addStop');
  });
});

describe('TradingManager: host-owned working order quantity editor', () => {
  const order = { id: 'o1', side: 'buy' as const, type: 'limit' as const, price: 30, quantity: 12, quantityEditable: true };
  const buttons = () => (manager as unknown as { buttons: { x: number; y: number; size: number; width?: number; action: { type: string } }[] }).buttons;
  const hasQuantity = () => buttons().some(b => b.action.type === 'editOrderQuantity');
  const render = () => manager.render(recordingCtx().ctx, unitViewport, theme);
  const prepare = () => { manager.setPositions([]); manager.setOrders([order]); render(); };
  const centre = () => {
    const b = buttons().find(b => b.action.type === 'editOrderQuantity')!;
    return { x: b.x + (b.width ?? b.size) / 2, y: b.y + b.size / 2 };
  };
  it('is opt-in, emits only an editor intent on release, never mutates the order, and preserves cancel', () => {
    expect(hasQuantity()).toBe(false);
    prepare(); const at = centre();
    expect(manager.isOverButton(at)).toBe(true);
    expect(manager.onPointerDown(at, unitViewport)).toBe(true);
    expect(events).toEqual([]);
    expect(manager.onPointerUp(at)).toBe(true);
    expect(events).toEqual([{ event: 'orderQuantityClick', data: { orderId: 'o1', quantity: 12, price: 30 } }]);
    expect(manager.getOrders()).toEqual([order]);
    click(buttonCentre('cancelOrder'));
    expect(events[1]).toEqual({ event: 'orderCancel', data: { orderId: 'o1' } });
  });
  it('leaves normal price-line dragging intact', () => {
    prepare();
    expect(manager.onPointerDown({ x: 400, y: 70 }, unitViewport)).toBe(true);
    manager.onPointerMove({ x: 400, y: 60 }, unitViewport);
    manager.onPointerUp({ x: 400, y: 60 });
    expect(events).toEqual([{ event: 'orderModify', data: { orderId: 'o1', newPrice: expect.closeTo(40), previousPrice: 30 } }]);
  });
  it('suppresses quantity clicks while locked, hidden, non-draggable, changed or cancelled mid-press', () => {
    prepare(); let at = centre();
    manager.onPointerDown(at, unitViewport); manager.setLocked(true); manager.onPointerUp(at);
    render(); expect(hasQuantity()).toBe(false);
    manager.setLocked(false); prepare(); at = centre();
    manager.onPointerDown(at, unitViewport); manager.setOrders([{ ...order, quantity: 13 }]); manager.onPointerUp(at);
    prepare(); at = centre(); manager.onPointerDown(at, unitViewport); manager.cancelPointer(); manager.onPointerUp(at);
    manager.onPointerDown(at, unitViewport); manager.onPointerUp({ x: at.x, y: at.y - 40 });
    manager.setOrders([{ ...order, draggable: false }]); render(); expect(hasQuantity()).toBe(false);
    prepare(); at = centre(); manager.onPointerDown(at, unitViewport); manager.setHidden(true); manager.onPointerUp(at); render();
    expect(hasQuantity()).toBe(false); expect(events).toEqual([]);
  });
});

describe('TradingManager: host-owned quantity split gesture', () => {
  const order = { id: 'split', side: 'sell' as const, type: 'limit' as const, price: 70, quantity: 5, quantitySplitDraggable: true, quantityEditable: true };
  const render = () => { const rec = recordingCtx(); manager.render(rec.ctx, unitViewport, theme); return rec.texts; };
  const prepare = (over = {}) => { manager.setPositions([]); manager.setOrders([{ ...order, ...over }]); render(); return buttonCentre('editOrderQuantity'); };
  const drag = (at: { x: number; y: number }) => ({ x: 200, y: at.y + 10 });
  it('previews the selected quantity and emits only one host intent on release, leaving the book unchanged', () => {
    const at = prepare();
    manager.onPointerDown(at, unitViewport);
    expect(manager.onQuantityGestureKeyDown('2')).toBe(true);
    expect(manager.onQuantityGestureKeyDown('2', true)).toBe(true);
    expect(manager.onQuantityGestureKeyDown('x')).toBe(false);
    expect(render()).toContain('2/5');
    expect(events).toEqual([]);
    manager.onPointerMove(drag(at), unitViewport);
    const labels = render();
    expect(labels).toContain('2');
    expect(labels).toContain('3');
    expect(manager.getOrders()).toEqual([order]);
    expect(events).toEqual([]);
    manager.onPointerUp(drag(at));
    expect(events).toEqual([{ event: 'orderQuantityDrag', data: { orderId: 'split', quantity: 5, moveQuantity: 2, previousPrice: 70, newPrice: expect.closeTo(60) } }]);
    expect(manager.getOrders()).toEqual([order]);
    expect(manager.onQuantityGestureKeyDown('2')).toBe(false);
  });
  it('defaults to one, clamps oversize and accepts multi-digit or corrected quantity', () => {
    for (const [digits, expected] of [[[], 1], [['9'], 5], [['1', '2'], 5], [['4', 'Backspace', '2'], 2]] as const) {
      events.length = 0;
      const at = prepare();
      manager.onPointerDown(at, unitViewport);
      for (const key of digits) manager.onQuantityGestureKeyDown(key);
      manager.onPointerMove(drag(at), unitViewport);
      manager.onPointerUp(drag(at));
      expect(events).toHaveLength(1);
      expect(events[0].data).toMatchObject({ moveQuantity: expected });
    }
    events.length = 0;
    const at = prepare({ quantity: 50 });
    manager.onPointerDown(at, unitViewport);
    manager.onQuantityGestureKeyDown('1');
    manager.onQuantityGestureKeyDown('2');
    manager.onPointerMove(drag(at), unitViewport);
    manager.onPointerUp(drag(at));
    expect(events[0].data).toMatchObject({ moveQuantity: 12, quantity: 50 });
  });
  it('does not send for a cancelled, changed, locked, hidden or outside gesture', () => {
    for (const cancel of [
      () => manager.onQuantityGestureKeyDown('Escape'),
      () => manager.setOrders([{ ...order, quantity: 4 }]),
      () => manager.setLocked(true),
      () => manager.setHidden(true),
      () => manager.cancelPointer(),
      () => manager.cancelQuantityGesture(),
    ]) {
      manager.setLocked(false); manager.setHidden(false);
      const at = prepare();
      manager.onPointerDown(at, unitViewport);
      manager.onPointerMove(drag(at), unitViewport);
      cancel();
      manager.onPointerUp(drag(at));
    }
    manager.setLocked(false); manager.setHidden(false);
    const at = prepare(); manager.onPointerDown(at, unitViewport); manager.onPointerMove(drag(at), unitViewport); manager.onPointerUp({ x: -100, y: 50 });
    expect(events).toEqual([]);
  });
  it('preserves the ordinary quantity editor click and does not turn its drag into a split without opt-in', () => {
    const at = prepare({ quantitySplitDraggable: false });
    manager.onPointerDown(at, unitViewport);
    expect(manager.onQuantityGestureKeyDown('2')).toBe(false);
    manager.onPointerMove(drag(at), unitViewport);
    manager.onPointerUp(drag(at));
    expect(events).toEqual([]);
    click(at);
    expect(events[0]).toEqual({ event: 'orderQuantityClick', data: { orderId: 'split', quantity: 5, price: 70 } });
  });
});

describe('TradingManager: sliding to the number of contracts to split off', () => {
  const order = { id: 'split', side: 'sell' as const, type: 'limit' as const, price: 70, quantity: 5, quantitySplitDraggable: true };
  const render = () => { const rec = recordingCtx(); manager.render(rec.ctx, unitViewport, theme); return rec.texts; };
  const hold = (quantity: number, presets?: number[], price = 70) => {
    manager.setConfig({ quantityPicker: { presets } });
    manager.setPositions([]); manager.setOrders([{ ...order, quantity, price }]); render();
    const at = buttonCentre('editOrderQuantity');
    manager.onPointerDown(at, unitViewport);
    return at;
  };
  const row = () => render().filter((t) => /^\d+$/.test(t));
  const moved = () => (events.at(-1)?.data as { moveQuantity: number } | undefined)?.moveQuantity;

  it('shows every number up to ten contracts, and the presets above that', () => {
    hold(5); expect(row()).toEqual(['1', '2', '3', '4', '5']); manager.cancelPointer();
    hold(10); expect(row()).toHaveLength(10); manager.cancelPointer();
    hold(20, [10, 4, 2, 4, 50, 0, 1.5]); expect(row()).toEqual(['1', '2', '4', '10', '20']); manager.cancelPointer();
    hold(12); expect(row()).toEqual(['1', '2', '3', '5', '10', '12']); manager.cancelPointer();
    hold(1); expect(row()).not.toContain('2');
  });
  it('picks more to the right and fewer to the left, and keeps the number once the line moves', () => {
    const at = hold(5);
    manager.onPointerMove({ x: at.x + 500, y: at.y + 6 }, unitViewport); expect(render()).toContain('5/5');
    manager.onPointerMove({ x: at.x - 50, y: at.y - 6 }, unitViewport); expect(render()).toContain('1/5');
    // Back at the left end, the next number is one step away again.
    const slideTo = (n: number) => { let x = at.x - 50; while (!render().includes(`${n}/5`)) { if (x > at.x + 300) throw new Error(`no ${n}`); manager.onPointerMove({ x: ++x, y: at.y }, unitViewport); } return x; };
    const x = slideTo(3);
    manager.onPointerMove({ x, y: at.y + 20 }, unitViewport);
    // Locked: the row is gone, and a crooked finger changes nothing.
    expect(render()).not.toContain('3/5');
    manager.onPointerMove({ x: at.x + 500, y: at.y + 25 }, unitViewport);
    manager.onPointerMove({ x: at.x, y: at.y + 20 }, unitViewport);
    manager.onPointerUp({ x: at.x, y: at.y + 20 });
    expect(events).toEqual([{ event: 'orderQuantityDrag', data: { orderId: 'split', quantity: 5, moveQuantity: 3, previousPrice: 70, newPrice: expect.closeTo(50) } }]);
  });
  it('keeps the number when the finger sets off up or down at an angle', () => {
    const at = hold(5);
    let x = at.x;
    while (!render().includes('3/5')) manager.onPointerMove({ x: ++x, y: at.y }, unitViewport);
    for (let i = 1; i <= 20; i++) manager.onPointerMove({ x: x + i * 1.5, y: at.y + i * 2 }, unitViewport);
    manager.onPointerUp({ x: x + 30, y: at.y + 40 });
    expect(moved()).toBe(3);
  });
  it('follows an unsteady finger and a thumb\'s arc without letting the line go', () => {
    const at = hold(5);
    for (let i = 1; i <= 60; i++) manager.onPointerMove({ x: at.x + i * 3, y: at.y - i * 0.8 + (i % 2 ? 5 : -5) }, unitViewport);
    expect(render()).toContain('5/5');
    expect(manager.isPickingQuantity()).toBe(true);
  });
  it('says when a number is being picked, for the crosshair to stay out of the way', () => {
    const at = hold(5); expect(manager.isPickingQuantity()).toBe(true);
    manager.onPointerMove({ x: at.x, y: at.y + 20 }, unitViewport); expect(manager.isPickingQuantity()).toBe(false);
    manager.onPointerUp({ x: at.x, y: at.y + 20 }); expect(manager.isPickingQuantity()).toBe(false);
    hold(1); expect(manager.isPickingQuantity()).toBe(false);
  });
  it('still splits off one when dragged straight up or down', () => {
    const at = hold(5);
    manager.onPointerMove({ x: at.x + 3, y: at.y + 20 }, unitViewport); manager.onPointerUp({ x: at.x + 3, y: at.y + 20 });
    expect(moved()).toBe(1);
  });
  it('sends nothing when let go before the line moved, or back on it', () => {
    let at = hold(5);
    manager.onPointerMove({ x: at.x + 60, y: at.y + 8 }, unitViewport); manager.onPointerUp({ x: at.x + 60, y: at.y + 8 });
    at = hold(5);
    manager.onPointerMove({ x: at.x, y: at.y + 30 }, unitViewport); manager.onPointerMove(at, unitViewport); manager.onPointerUp(at);
    at = hold(5);
    manager.onPointerMove({ x: at.x, y: at.y + 8 }, unitViewport); manager.onPointerUp({ x: at.x, y: at.y + 8 });
    expect(events).toEqual([]);
  });
  it('takes a slide that ends on the price axis, and starts at one again next time', () => {
    let at = hold(5);
    const end = { x: unitViewport.chartRect.x + unitViewport.chartRect.width + 20, y: at.y + 20 };
    manager.onPointerMove({ x: end.x, y: at.y }, unitViewport); manager.onPointerMove(end, unitViewport); manager.onPointerUp(end);
    expect(moved()).toBe(5);
    at = hold(5); expect(render()).toContain('1/5');
  });
  it('lets typed digits win over a slide, and a later slide over the digits', () => {
    const at = hold(5);
    manager.onPointerMove({ x: at.x + 500, y: at.y }, unitViewport); manager.onQuantityGestureKeyDown('2'); expect(render()).toContain('2/5');
    manager.onPointerMove({ x: at.x, y: at.y }, unitViewport); expect(render()).toContain('1/5');
  });
  it('is off without the option', () => {
    manager.setConfig({ quantityPicker: undefined });
    manager.setPositions([]); manager.setOrders([order]); render();
    const at = buttonCentre('editOrderQuantity');
    manager.onPointerDown(at, unitViewport); expect(row()).not.toContain('4');
    manager.onPointerMove({ x: at.x + 100, y: at.y }, unitViewport); expect(render()).toContain('1/5');
  });
});

describe('native merge preview and drop share the exact destination', () => {
  const source = { id: 'source', side: 'sell' as const, type: 'limit' as const, price: 80, quantity: 2, quantitySplitDraggable: true };
  const destination = { ...source, id: 'dest', price: 40, quantity: 1 };
  const render = () => manager.render(recordingCtx().ctx, unitViewport, theme);
  const setup = () => { manager.setConfig({ orderMergeTickSize: 1 }); manager.setPositions([]); manager.setOrders([source, destination]); render(); };
  it('shows the combined quantity and emits the exact destination price for a split', () => {
    setup();
    const at = buttonCentre('editOrderQuantity', { orderId: 'source' });
    manager.onPointerDown(at, unitViewport);
    const end = { x: at.x, y: at.y + 39.6 };
    manager.onPointerMove(end, unitViewport);
    const drawn = recordingCtx(); manager.render(drawn.ctx, unitViewport, theme);
    expect(drawn.texts).toContain('Merge · Sell limit');
    expect(drawn.texts).toContain('2');
    expect(events).toEqual([]);
    manager.onPointerUp(end);
    expect(events).toEqual([{ event: 'orderQuantityDrag', data: { orderId: 'source', quantity: 2, moveQuantity: 1, previousPrice: 80, newPrice: 40 } }]);
    expect(manager.getOrders()).toEqual([source, destination]);
  });
  it('normal drag merges the entire quantity and shows one combined preview', () => {
    setup(); const at = { x: 400, y: 20 }, end = { x: 400, y: 59.6 };
    manager.onPointerDown(at, unitViewport); manager.onPointerMove(end, unitViewport);
    const drawn = recordingCtx(); manager.render(drawn.ctx, unitViewport, theme);
    expect(drawn.texts).toContain('Merge · Sell limit'); expect(drawn.texts).toContain('3');
    manager.onPointerUp(end);
    expect(events).toEqual([{ event: 'orderModify', data: { orderId: 'source', previousPrice: 80, newPrice: 40 } }]);
  });
  it('a host-vetoed destination has no merge cue, and a changed book cancels a shown merge', () => {
    setup(); manager.setConfig({ orderMergeAllowed: () => false });
    const at = buttonCentre('editOrderQuantity', { orderId: 'source' }), end = { x: at.x, y: at.y + 39.6 };
    manager.onPointerDown(at, unitViewport); manager.onPointerMove(end, unitViewport);
    const denied = recordingCtx(); manager.render(denied.ctx, unitViewport, theme);
    expect(denied.texts).not.toContain('Merge · Sell limit'); manager.cancelPointer();
    manager.setConfig({ orderMergeAllowed: () => true }); render();
    const again = buttonCentre('editOrderQuantity', { orderId: 'source' });
    manager.onPointerDown(again, unitViewport); manager.onPointerMove(end, unitViewport);
    const shown = recordingCtx(); manager.render(shown.ctx, unitViewport, theme);
    expect(shown.texts).toContain('Merge · Sell limit');
    manager.setOrders([source, { ...destination, price: 41 }]); manager.onPointerUp(end);
    expect(events).toEqual([]);
  });
});

describe('exact tick merge and temporary overlap', () => {
  const source = { id: 'source', side: 'sell' as const, type: 'limit' as const, price: 80, quantity: 2, quantitySplitDraggable: true };
  const dest = { ...source, id: 'dest', price: 40, quantity: 1 };
  const setup = () => { manager.setConfig({ orderMergeTickSize: 1, tagSide: 'left' }); manager.setPositions([]); manager.setOrders([source, dest]); manager.render(recordingCtx().ctx, unitViewport, theme); };
  it('lets a split overlap without jumping or moving the stationary label, then separates labels on release', () => {
    setup();
    const at = buttonCentre('editOrderQuantity', { orderId: 'source' });
    manager.onPointerDown(at, unitViewport);
    const end = { x: at.x, y: at.y + 39 }; // price 41, one tick away
    manager.onPointerMove(end, unitViewport);
    const drawn = recordingCtx(); manager.render(drawn.ctx, unitViewport, theme);
    expect(drawn.texts).not.toContain('Merge · Sell limit');
    const near = manager.tagRects().filter(rect => rect.y > 40);
    expect(near).toHaveLength(2);
    expect(near[0].x).toBe(near[1].x);
    manager.onPointerUp(end);
    expect(events).toEqual([{ event: 'orderQuantityDrag', data: { orderId: 'source', quantity: 2, moveQuantity: 1, previousPrice: 80, newPrice: 41 } }]);
    manager.setOrders([{ ...source, quantity: 1 }, dest, { ...source, id: 'split', price: 41, quantity: 1 }]);
    manager.render(recordingCtx().ctx, unitViewport, theme);
    const settled = manager.tagRects().filter(rect => rect.y > 40);
    expect(settled).toHaveLength(2);
    expect(settled[0].x).not.toBe(settled[1].x);
  });
  it('takes a line let go over the price axis, but not one let go beyond the plot', () => {
    const axis = unitViewport.chartRect.x + unitViewport.chartRect.width + 20;
    const drop = (end: { x: number; y: number }) => { setup(); events.length = 0; manager.onPointerDown({ x: 400, y: 20 }, unitViewport); manager.onPointerMove(end, unitViewport); manager.render(recordingCtx().ctx, unitViewport, theme); manager.onPointerUp(end); return events.length; };
    expect(drop({ x: axis, y: 50 })).toBe(1);
    expect(events[0]).toEqual({ event: 'orderModify', data: { orderId: 'source', previousPrice: 80, newPrice: 50 } });
    expect(drop({ x: axis + 200, y: 50 })).toBe(0);
    expect(drop({ x: 400, y: unitViewport.chartRect.y + unitViewport.chartRect.height + 30 })).toBe(0);
    expect(drop({ x: -100, y: 50 })).toBe(0);
  });
  it('moves a line that passed another in the last frame drawn before it was let go', () => {
    setup(); events.length = 0;
    manager.onPointerDown({ x: 400, y: 20 }, unitViewport);
    manager.onPointerMove({ x: 400, y: 60 }, unitViewport);
    const drawn = recordingCtx(); manager.render(drawn.ctx, unitViewport, theme);
    expect(drawn.texts).toContain('Merge · Sell limit');
    manager.onPointerMove({ x: 400, y: 75 }, unitViewport); manager.onPointerUp({ x: 400, y: 75 });
    expect(events).toEqual([{ event: 'orderModify', data: { orderId: 'source', previousPrice: 80, newPrice: 25 } }]);
  });
  it('normal drag merges only the destination tick and emits the rounded nonmerge price', () => {
    for (const price of [40.4, 39.6, 40.6, 39.4, 41, 39]) {
      setup(); events.length = 0;
      const at = { x: 400, y: 20 }, end = { x: 400, y: 100 - price };
      manager.onPointerDown(at, unitViewport); manager.onPointerMove(end, unitViewport);
      const drawn = recordingCtx(); manager.render(drawn.ctx, unitViewport, theme);
      const merge = Math.round(price) === 40;
      expect(drawn.texts.includes('Merge · Sell limit')).toBe(merge);
      manager.onPointerUp(end);
      expect(events).toEqual([{ event: 'orderModify', data: { orderId: 'source', previousPrice: 80, newPrice: Math.round(price) } }]);
    }
  });
});

describe('vetoed exact tick never falls back to an unshown merge', () => {
  const source = { id: 'source', side: 'sell' as const, type: 'limit' as const, price: 80, quantity: 2, quantitySplitDraggable: true };
  const destination = { ...source, id: 'dest', price: 40, quantity: 1 };
  it('cancels normal and split drops on a vetoed destination tick', () => {
    for (const split of [false, true]) {
      manager.setPositions([]); manager.setConfig({ orderMergeTickSize: 1, orderMergeAllowed: () => false });
      manager.setOrders([source, destination]); manager.render(recordingCtx().ctx, unitViewport, theme);
      const at = split ? buttonCentre('editOrderQuantity', { orderId: 'source' }) : { x: 400, y: 20 };
      const end = { x: at.x, y: at.y + 39.6 };
      manager.onPointerDown(at, unitViewport); manager.onPointerMove(end, unitViewport);
      const drawn = recordingCtx(); manager.render(drawn.ctx, unitViewport, theme);
      expect(drawn.texts).not.toContain('Merge · Sell limit');
      manager.onPointerUp(end);
      expect(events).toEqual([]);
    }
  });
});

describe('SL and TP dragged out of a working order (addStops)', () => {
  const order = { id: 'o1', side: 'buy' as const, type: 'limit' as const, price: 30, quantity: 2 };
  const draw = () => manager.render(recordingCtx().ctx, unitViewport, theme);
  const types = () => (manager as unknown as { buttons: { action: { type: string } }[] }).buttons.map((b) => b.action.type);

  it('offers nothing unless the order opts in, and only what it asks for', () => {
    expect(types()).not.toContain('addOrderStop');
    manager.setOrders([{ ...order, addStops: ['takeProfit'] }]);
    draw();
    expect(types().filter((t) => t === 'addOrderStop')).toHaveLength(1);
    expect(() => buttonCentre('addOrderStop', { which: 'stopLoss' })).toThrow();
  });

  it('reports where it is let go, once, and nothing for a tap', () => {
    manager.setPositions([]);
    manager.setOrders([{ ...order, addStops: ['stopLoss', 'takeProfit'] }]);
    draw();
    const at = buttonCentre('addOrderStop', { which: 'stopLoss' });
    click(at);
    expect(events).toEqual([]);
    manager.onPointerDown(at, unitViewport);
    manager.onPointerMove({ x: at.x, y: at.y + 10 }, unitViewport);
    // A new snapshot of the same order or of the positions does not end the drag.
    manager.setOrders([{ ...order, addStops: ['stopLoss', 'takeProfit'] }]);
    manager.setPositions([]);
    draw();
    expect(types().filter((t) => t === 'addOrderStop')).toHaveLength(1);
    manager.onPointerUp({ x: at.x, y: at.y + 10 });
    expect(events).toHaveLength(1);
    expect(events[0].event).toBe('orderStopAdd');
    const data = events[0].data as { orderId: string; stopLoss: number };
    expect(Object.keys(data)).toEqual(['orderId', 'stopLoss']);
    expect(data.orderId).toBe('o1');
    expect(data.stopLoss).not.toBe(30);
  });

  it('writes the amount in the host\'s own words while it is dragged', () => {
    const seen: number[] = [];
    manager.setConfig({ protectiveAmountLabel: (ctx) => { seen.push(ctx.entryPrice, ctx.openQuantity); return 'mine'; } });
    manager.setPositions([]);
    manager.setOrders([{ ...order, addStops: ['stopLoss'] }]);
    draw();
    const at = buttonCentre('addOrderStop');
    manager.onPointerDown(at, unitViewport);
    manager.onPointerMove({ x: at.x, y: at.y + 10 }, unitViewport);
    draw();
    expect(seen).toEqual([30, 2]);
  });

  it('sends nothing when the order fills during the drag, or the lines are locked', () => {
    manager.setPositions([]);
    manager.setOrders([{ ...order, addStops: ['stopLoss'] }]);
    draw();
    const at = buttonCentre('addOrderStop');
    manager.onPointerDown(at, unitViewport);
    manager.onPointerMove({ x: at.x, y: at.y + 10 }, unitViewport);
    manager.setOrders([]);
    manager.onPointerUp({ x: at.x, y: at.y + 10 });
    expect(events).toEqual([]);
    manager.setOrders([{ ...order, addStops: ['stopLoss'] }]);
    manager.setLocked(true);
    draw();
    expect(types()).not.toContain('addOrderStop');
  });
});
