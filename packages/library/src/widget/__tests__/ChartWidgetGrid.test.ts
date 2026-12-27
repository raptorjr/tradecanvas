// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { ChartOptions, DrawingStyle, ChartStyleOverridesPatch } from '@tradecanvas/commons';
import { memoryLayouts, type LayoutStorage } from '../../state/layoutStorage.js';

/** Stand-in for the canvas-backed Chart: records what the grid asks of it. */
class FakeChart {
  static all: FakeChart[] = [];
  drawings: unknown[] = [];
  selectedDrawingIds: string[] = [];
  toolStyles = new Map<string, Partial<DrawingStyle>>();
  getSelectedDrawingIds(): string[] { return this.selectedDrawingIds; }
  getFeatures() { return { trading: false }; }
  setSelectedDrawingStyle(style: Partial<DrawingStyle>, id: string): boolean {
    const drawing = this.drawings.find(d => (d as { id: string }).id === id) as { style: DrawingStyle } | undefined;
    if (!drawing) return false;
    Object.assign(drawing.style, style);
    return true;
  }
  getDrawingToolDefaults(): Record<string, never> { return {}; }
  setDrawingToolStyle(type: string, style: Partial<DrawingStyle>): void { this.toolStyles.set(type, { ...style }); }
  crosshair: (number | null)[] = [];
  crosshairPrices: (number | null)[] = [];
  trackPrice = false;
  ranges: [number, number][] = [];
  data = [{ time: 100 }, { time: 200 }, { time: 300 }];
  private listeners = new Map<string, ((e: { payload: unknown }) => void)[]>();

  constructor(_host: HTMLElement, public options: ChartOptions) {
    FakeChart.all.push(this);
    return new Proxy(this, {
      get: (target, key, receiver) =>
        key in target ? Reflect.get(target, key, receiver) : () => undefined,
    });
  }

  on(event: string, cb: (e: { payload: unknown }) => void): void {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), cb]);
  }
  emit(event: string, payload: unknown = {}): void {
    for (const cb of this.listeners.get(event) ?? []) cb({ payload });
  }
  setCrosshairTime(time: number | null, price: number | null = null): void { this.crosshair.push(time); this.crosshairPrices.push(price); }
  setCrosshairPriceTracking(on: boolean): void { this.trackPrice = on; }
  setVisibleRange(from: number, to: number): void { this.ranges.push([from, to]); }
  tool: string | null = null;
  magnet = 'off';
  stay = false;
  drawingStyle = { color: '#4c8dff', lineWidth: 1, lineStyle: 'solid' } as DrawingStyle;
  setDrawingStyle(style: Partial<DrawingStyle>): void { Object.assign(this.drawingStyle, style); }
  getDrawingStyle(): DrawingStyle { return { ...this.drawingStyle, ...(this.tool ? this.toolStyles.get(this.tool) : undefined) }; }
  setDrawingTool(tool: string | null): void { if (this.tool !== tool) { this.tool = tool; this.emit('drawingToolChange', { tool }); } }
  getDrawingTool(): string | null { return this.tool; }
  setDrawingMagnetMode(mode: string): void { this.magnet = mode; }
  setStayInDrawingMode(stay: boolean): void { this.stay = stay; }
  getDrawings(): unknown[] { return this.drawings; }
  setDrawings(d: unknown[]): void { this.drawings = d; }
  saveState(): string { return JSON.stringify({ version: 2, chartType: 'candlestick', drawings: this.drawings }); }
  loadState(json: string): void { this.drawings = (JSON.parse(json) as { drawings: unknown[] }).drawings; }
  getData(): { time: number }[] { return this.data; }
  getActiveIndicators(): unknown[] { return []; }
  getIndicatorPanes(): unknown[] { return []; }
  getPlotRect() { return { x: 0, y: 0, width: 600, height: 300 }; }
  getLegendBottom(): number { return 40; }
  isTimeAligned(): boolean { return true; }
  isTimeframeAllowed(): boolean { return true; }
  getOrders(): unknown[] { return []; }
  getPositions(): unknown[] { return []; }
  getFills(): unknown[] { return []; }
  getIndicatorOutput(): null { return null; }
  overrides: unknown[] = [];
  userOverrides: ChartStyleOverridesPatch = {};
  themeName = 'dark';
  getTheme() { return { name: this.themeName }; }
  applyOverrides(patch: ChartStyleOverridesPatch, options?: { layer: string }): void {
    this.overrides.push(patch);
    if (options?.layer === 'user') this.userOverrides = { ...this.userOverrides, ...patch };
  }
  getOverrides(): ChartStyleOverridesPatch { return this.userOverrides; }
  formatPrice(v: number): string { return v.toFixed(2); }
  replay: (string | number)[] = [];
  replaying = false;
  isReplayActive(): boolean { return this.replaying; }
  replayStart(config: { startIndex: number }): void { this.replaying = true; this.replay.push(`start ${config.startIndex}`); }
  replaySeekToTime(time: number): void { this.replay.push(`seek ${time}`); }
  replayStop(): void { this.replaying = false; this.replay.push('stop'); }
  destroy(): void { this.emit('replayState', { state: 'stopped' }); }
}

vi.mock('../../Chart.js', () => ({ Chart: FakeChart }));

const { ChartWidgetGrid, readGridLayout } = await import('../ChartWidgetGrid.js');

let host: HTMLDivElement;
let grid: InstanceType<typeof ChartWidgetGrid>;
let storage: LayoutStorage;

const make = (options: ConstructorParameters<typeof ChartWidgetGrid>[1] = {}) => {
  grid = new ChartWidgetGrid(host, {
    widget: { watchlist: false },
    cells: [{ symbol: 'AAA' }, { symbol: 'BBB' }, { symbol: 'CCC' }, { symbol: 'DDD' }],
    layouts: { storage, debounceMs: 10 },
    ...options,
  });
  return grid;
};
const symbols = () => [...host.querySelectorAll('.tcw-grid-cell [data-role="symbol"]')].map((b) => b.textContent);
const charts = () => grid.getWidgets().map((w) => w.getChart() as unknown as FakeChart);
const syncButton = (label: string) => [...host.querySelectorAll<HTMLButtonElement>('.tcw-grid-sync')].find((b) => b.textContent === label)!;
const layoutButton = () => host.querySelector<HTMLButtonElement>('.tcw-grid-layout-btn')!;
const cellAreas = () => [...host.querySelectorAll<HTMLElement>('.tcw-grid-cell')].map((c) => c.style.gridArea);
const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r(undefined)));

beforeEach(() => {
  localStorage.clear();
  FakeChart.all = [];
  storage = memoryLayouts();
  host = document.createElement('div');
  document.body.appendChild(host);
});

afterEach(() => {
  grid.destroy();
  host.remove();
});

describe('ChartWidgetGrid', () => {
  it('replaces the active chart replay button with the layout picker and restores it on chart switches', () => {
    make({
      bar: false,
      sharedToolbar: true,
      layoutPickerInToolbar: true,
      layouts: false,
      widget: { watchlist: false, features: { replay: true, 'toolbar.replay': true } },
    });
    const sharedToolbar = host.querySelector('.tcw-grid-active-toolbar');
    const picker = host.querySelector<HTMLButtonElement>('.tcw-grid-layout-btn')!;
    const toolbars = [...host.querySelectorAll<HTMLElement>('.tcw-toolbar')];
    // This fixture's inactive widget doesn't expose the optional Replay
    // control by default. Supply the native node so the grid's restore/move
    // behavior is exercised for both charts.
    if (!toolbars[1].querySelector('[data-role="replay"]')) {
      const replay = document.createElement('button');
      replay.dataset.role = 'replay';
      toolbars[1].appendChild(replay);
    }
    const replayButtons = toolbars.map(toolbar => toolbar.querySelector('[data-role="replay"]'));
    const cells = (grid as unknown as { cells: { toolbar: HTMLElement | null; replayButton: HTMLElement | null }[] }).cells;
    const originalReplayButton = cells[0].replayButton;
    // The first chart's native Replay button has already been replaced by
    // the picker during grid construction, so capture the parked node.
    replayButtons[0] = originalReplayButton;

    expect(picker).toBeTruthy();
    expect(picker.parentElement).toBe(toolbars[0]);
    expect(originalReplayButton).toBeTruthy();
    expect(originalReplayButton?.parentElement).not.toBe(toolbars[0]);

    // Simulate lost cached references (for example after widget chrome is
    // rebuilt). Synchronization must rediscover the live toolbar and Replay
    // button rather than leaving the native button visible.
    picker.replaceWith(originalReplayButton!);
    picker.remove();
    cells[0].toolbar = null;
    cells[0].replayButton = null;
    // Force a real active-chart transition; setActive is intentionally a
    // no-op when asked to activate the chart that is already active.
    grid.setActive(1);
    grid.setActive(0);
    expect(picker.parentElement).toBe(toolbars[0]);
    expect(replayButtons[0]?.parentElement).not.toBe(toolbars[0]);
    expect(replayButtons[1]?.parentElement).toBe(toolbars[1]);

    grid.setActive(1);
    expect(picker.parentElement).toBe(toolbars[1]);
    expect(replayButtons[0]?.parentElement).toBe(toolbars[0]);
    expect(replayButtons[1]?.parentElement).not.toBe(toolbars[1]);
    expect(sharedToolbar?.querySelectorAll('.tcw-toolbar')).toHaveLength(1);

    grid.setActive(0);
    expect(picker.parentElement).toBe(toolbars[0]);
    expect(replayButtons[0]?.parentElement).not.toBe(toolbars[0]);
    expect(replayButtons[1]?.parentElement).toBe(toolbars[1]);

    layoutButton().click();
    host.querySelector<HTMLButtonElement>('.tcw-grid-picker [role="menuitemradio"][aria-label="4 charts, 2 across and 2 down"]')!.click();
    expect(grid.getLayout()).toBe('2x2');
    expect(picker.parentElement).toBe(toolbars[0]);
  });

  it('keeps the grid picker in the toolbar when native replay is disabled (RR Metrics configuration)', () => {
    make({
      bar: false,
      layouts: false,
      sharedToolbar: true,
      layoutPickerInToolbar: true,
      sharedDrawingTools: true,
      widget: { watchlist: false, features: { replay: false, 'dock.watchlist': false, depthLadder: false } },
    });
    const assertPicker = () => {
      const activeToolbar = host.querySelector<HTMLElement>('.tcw-grid-active-toolbar .tcw-toolbar');
      const picker = host.querySelector<HTMLButtonElement>('.tcw-grid-layout-btn');
      expect(activeToolbar).toBeTruthy();
      expect(picker?.parentElement).toBe(activeToolbar);
      expect(activeToolbar?.querySelector('[data-role="replay"]')).toBeNull();
      expect(host.querySelectorAll('.tcw-grid-layout-btn')).toHaveLength(1);
    };
    assertPicker();
    grid.setLayout('2x2');
    assertPicker();
    grid.setActive(1);
    assertPicker();
    grid.setActive(2);
    assertPicker();
    layoutButton().click();
    host.querySelector<HTMLButtonElement>('.tcw-grid-picker [role="menuitemradio"][data-layout="1x2"]')!.click();
    expect(grid.getLayout()).toBe('1x2');
    assertPicker();
  });

  it('shows only the active chart drawing sidebar and status bar in the shared rails', () => {
    make({ sharedDrawingTools: true });
    const drawingRail = host.querySelector('.tcw-grid-shared-drawing-tools');
    const statusRail = host.querySelector('.tcw-grid-shared-statusbar');
    expect(drawingRail?.querySelectorAll('.tcw-sidebar')).toHaveLength(1);
    expect(statusRail?.querySelectorAll('.tcw-statusbar')).toHaveLength(1);

    grid.setActive(1);
    expect(drawingRail?.querySelectorAll('.tcw-sidebar')).toHaveLength(1);
    expect(statusRail?.querySelectorAll('.tcw-statusbar')).toHaveLength(1);
    expect(host.querySelectorAll('.tcw-grid-cell .tcw-sidebar:not([hidden])')).toHaveLength(0);
    expect(host.querySelectorAll('.tcw-grid-cell .tcw-statusbar:not([hidden])')).toHaveLength(0);

    grid.setActive(0);
    expect(drawingRail?.querySelectorAll('.tcw-sidebar')).toHaveLength(1);
    expect(statusRail?.querySelectorAll('.tcw-statusbar')).toHaveLength(1);
  });

  it('opens two charts side by side, each with its own symbol, the first one active', () => {
    make();
    expect(symbols()).toEqual(['AAA', 'BBB']);
    expect(grid.getActiveIndex()).toBe(0);
    expect(host.querySelector('.tcw-grid-cell-active')).toBe(host.querySelector('.tcw-grid-cell'));
    // The grid keeps the layouts: no layouts button on the charts themselves.
    expect(host.querySelectorAll('.tcw-grid-cell [data-role="layouts"]')).toHaveLength(0);
    expect(host.querySelectorAll('.tcw-grid-bar .tcw-layouts-btn')).toHaveLength(1);
  });

  it('grows and shrinks with the arrangement picked on its bar', () => {
    const changes: number[] = [];
    make({ onActiveChange: (i) => changes.push(i) });
    const pick = (label: string) => {
      layoutButton().click();
      host.querySelector<HTMLButtonElement>(`.tcw-grid-picker [role="menuitemradio"][aria-label="${label}"]`)!.click();
    };
    pick('4 charts, 2 across and 2 down');
    expect(symbols()).toEqual(['AAA', 'BBB', 'CCC', 'DDD']);
    expect(grid.getLayout()).toBe('2x2');
    grid.setActive(3);
    pick('One chart');
    expect(symbols()).toEqual(['DDD']);
    expect(grid.getActiveIndex()).toBe(0);
    expect(changes).toEqual([3, 0]);
    grid.setLayout('2x2');
    expect(symbols()).toEqual(['DDD', 'AAA', 'BBB', 'CCC']);
  });

  it('gives every chart the style overrides, and the charts it adds later too', () => {
    make();
    grid.applyOverrides({ 'grid.vertical.visible': false, 'legend.textColor': '#fff' });
    grid.applyOverrides({ 'legend.textColor': null });
    expect(charts().map((c) => c.overrides.length)).toEqual([2, 2]);
    grid.setLayout('2x2');
    expect(charts()[3].overrides).toEqual([{ 'grid.vertical.visible': false }]);
  });

  it('gives its charts no rail of panels each, unless asked', () => {
    make();
    expect(grid.getWidgets().map((w) => w.isFeatureOn('dock'))).toEqual([false, false]);
    grid.destroy();
    host.replaceChildren();
    make({ widget: { watchlist: false, features: { dock: true } } });
    expect(grid.getWidgets().map((w) => w.isFeatureOn('dock'))).toEqual([true, true]);
  });

  it('switches the widget parts of every chart, and of the charts it adds later', () => {
    make();
    grid.setFeatures({ 'toolbar.screenshot': false, sidebar: false });
    grid.setFeatures({ sidebar: true });
    expect(grid.getWidgets().map((w) => w.isFeatureOn('toolbar.screenshot'))).toEqual([false, false]);
    expect(grid.getWidgets().map((w) => w.isFeatureOn('sidebar'))).toEqual([true, true]);
    grid.setLayout('2x2');
    expect(grid.getWidget(3)!.isFeatureOn('toolbar.screenshot')).toBe(false);
    expect(grid.getWidget(3)!.isFeatureOn('sidebar')).toBe(true);
  });

  it('reads its arrangement picker’s arrow keys the way it is written: right to left, the left arrow goes on', () => {
    make({ widget: { watchlist: false, dir: 'rtl' } });
    layoutButton().click();
    const items = [...host.querySelectorAll<HTMLButtonElement>('.tcw-grid-picker [role="menuitemradio"]')];
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    expect(at).toBeGreaterThanOrEqual(0);
    const press = (key: string) => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    press('ArrowLeft');
    expect(document.activeElement).toBe(items[(at + 1) % items.length]);
    press('ArrowRight');
    expect(document.activeElement).toBe(items[at]);
  });

  it('is written right to left in a language that is, its bar as its charts, unless told a direction', () => {
    const direction = () => host.querySelector<HTMLElement>('.tcw-grid')!.dir;
    make({ widget: { watchlist: false, locale: 'ar', messages: {} } });
    expect(direction()).toBe('rtl');
    grid.destroy();
    host.replaceChildren();
    make({ widget: { watchlist: false, locale: 'ar', messages: {}, dir: 'ltr' } });
    expect(direction()).toBe('ltr');
    grid.destroy();
    host.replaceChildren();
    make({ widget: { watchlist: false, dir: 'rtl' } });
    expect(direction()).toBe('rtl');
    grid.destroy();
    host.replaceChildren();
    make();
    expect(direction()).toBe('ltr');
  });

  it('puts away the charts it shrinks from, and brings them back as they were', async () => {
    make({ layout: '1x3', cells: [{ symbol: 'AAA' }, { symbol: 'BBB' }, { symbol: 'CCC' }] });
    charts()[2].drawings = ['kept'];
    grid.setLayout('1x1');
    expect(symbols()).toEqual(['AAA']);
    // Saved with the grid, too.
    expect(grid.captureLayout().cells.map((c) => c.symbol)).toEqual(['AAA', 'BBB', 'CCC']);
    grid.setLayout('1x3');
    await nextFrame();
    expect(symbols()).toEqual(['AAA', 'BBB', 'CCC']);
    expect(charts()[2].drawings).toEqual(['kept']);
  });

  it('puts the drawings of the same symbol together when drawings sync is switched on', () => {
    make({ cells: [{ symbol: 'AAA' }, { symbol: 'AAA' }] });
    const [a, b] = charts();
    a.drawings = [{ id: 'd1' }];
    b.drawings = [{ id: 'd2' }];
    grid.setSync({ drawings: true });
    expect(a.drawings).toEqual([{ id: 'd1' }, { id: 'd2' }]);
    expect(b.drawings).toEqual([{ id: 'd1' }, { id: 'd2' }]);
    expect(a.drawings[0]).not.toBe(b.drawings[0]); // copies, not shared objects
  });

  it('refuses a stored arrangement that is only a property name', async () => {
    make();
    await expect(grid.applyLayoutContent(JSON.stringify({ v: 1, kind: 'grid', layout: 'constructor', cells: [] }))).resolves.toBe(false);
  });

  it('makes the chart pressed the active one', () => {
    make();
    host.querySelectorAll('.tcw-grid-cell')[1].dispatchEvent(new Event('pointerdown'));
    expect(grid.getActiveIndex()).toBe(1);
  });

  it('shows one native toolbar for the active chart when shared toolbar mode is enabled', () => {
    make({ sharedToolbar: true });
    const shared = host.querySelector('.tcw-grid-active-toolbar');
    expect(shared?.querySelectorAll('.tcw-toolbar')).toHaveLength(1);
    expect(host.querySelectorAll('.tcw-grid-cell .tcw-toolbar[hidden]')).toHaveLength(1);
    grid.setActive(1);
    expect(shared?.querySelectorAll('.tcw-toolbar')).toHaveLength(1);
    expect(host.querySelectorAll('.tcw-grid-cell .tcw-toolbar[hidden]')).toHaveLength(1);
    expect(grid.getActiveWidget()).toBe(grid.getWidget(1));
  });

  it('shows the drawing sidebar only once in shared drawing-tools mode', () => {
    make({ sharedDrawingTools: true });
    expect(host.querySelectorAll('.tcw-grid-shared-drawing-tools > .tcw-sidebar')).toHaveLength(1);
    expect(host.querySelectorAll('.tcw-grid-cell .tcw-sidebar:not([hidden])')).toHaveLength(0);
    grid.setActive(1);
    expect(host.querySelectorAll('.tcw-grid-shared-drawing-tools > .tcw-sidebar')).toHaveLength(1);
    expect(host.querySelectorAll('.tcw-grid-cell .tcw-sidebar:not([hidden])')).toHaveLength(0);
  });

  it('passes a symbol on only when symbols are synced', async () => {
    make();
    await grid.getWidget(0)!.setSymbol('XXX');
    expect(symbols()).toEqual(['XXX', 'BBB']);
    syncButton('Symbol').click();
    expect(syncButton('Symbol').getAttribute('aria-pressed')).toBe('true');
    expect(symbols()).toEqual(['XXX', 'XXX']); // lined up when switched on
    await grid.getWidget(1)!.setSymbol('YYY');
    expect(symbols()).toEqual(['YYY', 'YYY']);
  });

  it('passes an interval on when intervals are synced', async () => {
    make({ sync: { interval: true } });
    await grid.getWidget(1)!.setTimeframe('1h');
    expect(grid.getWidgets().map((w) => w.captureLayout().timeframe)).toEqual(['1h', '1h']);
  });

  it('shows the crosshair’s time on the other charts', () => {
    make();
    const [a, b] = charts();
    a.emit('crosshairMove', { bar: { time: 200 } });
    a.emit('crosshairLeave');
    expect(b.crosshair).toEqual([200, null]);
    syncButton('Crosshair').click();
    a.emit('crosshairMove', { bar: { time: 300 } });
    expect(b.crosshair).toEqual([200, null, null]); // cleared when switched off, then left alone
  });

  it('mirrors price on matching symbols only and preserves the time-only and off modes', async () => {
    make();
    await grid.getWidget(1)!.setSymbol(grid.getWidget(0)!.getSymbol());
    const [a, b] = charts();
    grid.setCrosshairSyncMode('both');
    expect(a.trackPrice).toBe(true);
    a.emit('crosshairMove', { bar: { time: 200 }, price: 105 });
    a.emit('crosshairMove', { bar: { time: 200 }, price: 106 });
    expect(b.crosshairPrices.slice(-2)).toEqual([105, 106]);
    await grid.getWidget(1)!.setSymbol('DIFFERENT');
    a.emit('crosshairMove', { bar: { time: 200 }, price: 107 });
    expect(b.crosshairPrices.at(-1)).toBeNull();
    expect(b.crosshair.at(-1)).toBe(200);
    grid.setCrosshairSyncMode('time');
    expect(a.trackPrice).toBe(false);
    a.emit('crosshairMove', { bar: { time: 300 }, price: 108 });
    expect(b.crosshairPrices.at(-1)).toBeNull();
    grid.setCrosshairSyncMode('off');
    expect(b.crosshair.at(-1)).toBeNull();
    const count = b.crosshair.length;
    a.emit('crosshairMove', { bar: { time: 300 }, price: 109 });
    expect(b.crosshair).toHaveLength(count);
  });

  it('moves the others to the times the chart in use shows', () => {
    make({ sync: { time: true } });
    const [a, b] = charts();
    a.emit('visibleRangeChange', { from: 0, to: 2 });
    expect(b.ranges).toEqual([[100, 300]]);
    b.emit('visibleRangeChange', { from: 1, to: 2 }); // not the chart in use
    expect(a.ranges).toEqual([]);
  });

  it('copies drawings to the charts of the same symbol, once a frame', async () => {
    make({ layout: '1x3', cells: [{ symbol: 'AAA' }, { symbol: 'AAA' }, { symbol: 'BBB' }], sync: { drawings: true } });
    const [a, b, c] = charts();
    const ray = { id: 'd1', type: 'horizontalRay', anchors: [{ time: 1796652000, price: 3778.7 }] };
    a.drawings = [ray];
    a.emit('drawingCreate');
    a.emit('drawingUpdate');
    await nextFrame();
    expect(b.drawings).toEqual([ray]);
    expect(b.drawings[0]).not.toBe(ray);
    expect(c.drawings).toEqual([]);
  });

  it('saves the whole grid as a layout and opens it again', async () => {
    make({ sync: { symbol: false } });
    charts()[1].drawings = ['line'];
    const saved = await grid.getLayoutSession()!.saveAs('Pair');
    const content = JSON.parse((await storage.load(saved.id))!.content);
    expect(content).toMatchObject({ v: 1, kind: 'grid', layout: '1x2', active: 0 });
    expect(content.cells.map((c: { symbol: string }) => c.symbol)).toEqual(['AAA', 'BBB']);

    grid.setLayout('2x2');
    syncButton('Time').click();
    await grid.getWidget(0)!.setSymbol('ZZZ');
    expect(await grid.getLayoutSession()!.open(saved.id)).toBe(true);
    expect(grid.getLayout()).toBe('1x2');
    expect(grid.getSync().time).toBe(false);
    expect(symbols()).toEqual(['AAA', 'BBB']);
    expect(charts()[1].drawings).toEqual(['line']);
  });

  it('a chart’s settings are in the grid layout and mark it changed', async () => {
    make();
    const saved = await grid.getLayoutSession()!.saveAs('G');
    grid.getWidgets()[0].setSettings({ volumeProfileVisible: true });
    expect(grid.captureLayout().cells[0].settings?.volumeProfileVisible).toBe(true);
    expect(grid.captureLayout().cells[1].settings?.volumeProfileVisible).toBe(false);
    await new Promise((r) => setTimeout(r, 30));
    expect(JSON.parse((await storage.load(saved.id))!.content).cells[0].settings.volumeProfileVisible).toBe(true);
  });

  it('keeps each chart’s settings under a key of its own', () => {
    make({ widget: { watchlist: false, persistSettings: true } });
    grid.getWidgets()[0].setSettings({ gridVisible: false });
    grid.getWidgets()[1].setSettings({ volumeVisible: false });
    expect(JSON.parse(localStorage.getItem('tcw:chart-settings:0')!).settings).toEqual({ gridVisible: false });
    expect(JSON.parse(localStorage.getItem('tcw:chart-settings:1')!).settings).toEqual({ volumeVisible: false });
    expect(localStorage.getItem('tcw:chart-settings')).toBeNull();
  });

  it('turns down content that is not a grid layout', async () => {
    make();
    expect(await grid.applyLayoutContent(JSON.stringify({ v: 1, kind: 'grid', layout: '9x9', cells: [] }))).toBe(false);
    expect(await grid.applyLayoutContent('nope')).toBe(false);
  });

  it('says when it makes a chart, at the start and as it grows', () => {
    const added: string[] = [];
    make({ onChartAdd: (w, i) => added.push(`${i}:${w.captureLayout().symbol}`) });
    grid.setLayout('1x3');
    expect(added).toEqual(['0:AAA', '1:BBB', '2:CCC']);
  });

  it('makes each chart its own data adapter', () => {
    const made: number[] = [];
    make({ adapter: (i) => { made.push(i); return { name: `feed${i}` } as never; } });
    expect(made).toEqual([0, 1]);
  });

  it('lets one feed in the shared options serve every chart, each with its own adapter', () => {
    const feed = { name: 'pulled', getBars: async () => [], subscribeBars: () => () => {} };
    make({ widget: { watchlist: false, feed } });
    const adapters = grid.getWidgets().map((w) => (w as unknown as { adapter: { name: string } }).adapter);
    expect(adapters.map((a) => a.name)).toEqual(['pulled', 'pulled']);
    expect(adapters[0]).not.toBe(adapters[1]);
  });

  it("keeps a chart's own feed over the grid's adapter maker", () => {
    const feed = { name: 'own', getBars: async () => [], subscribeBars: () => () => {} };
    make({ adapter: (i) => ({ name: `feed${i}` }) as never, cells: [{ symbol: 'AAA', feed }, { symbol: 'BBB' }] });
    const names = grid.getWidgets().map((w) => (w as unknown as { adapter: { name: string } }).adapter.name);
    expect(names).toEqual(['own', 'feed1']);
  });

  it("uses a shared feed over the grid's adapter maker, which it then never calls", () => {
    const feed = { name: 'shared', getBars: async () => [], subscribeBars: () => () => {} };
    const maker = vi.fn((i: number) => ({ name: `feed${i}` }) as never);
    make({ widget: { watchlist: false, feed }, adapter: maker });
    const names = grid.getWidgets().map((w) => (w as unknown as { adapter: { name: string } }).adapter.name);
    expect(names).toEqual(['shared', 'shared']);
    expect(maker).not.toHaveBeenCalled();
  });

  it("keeps a chart's own adapter over a feed shared by all", () => {
    const feed = { name: 'shared', getBars: async () => [], subscribeBars: () => () => {} };
    make({ widget: { watchlist: false, feed }, cells: [{ symbol: 'AAA', adapter: { name: 'mine' } as never }, { symbol: 'BBB' }] });
    const names = grid.getWidgets().map((w) => (w as unknown as { adapter: { name: string } }).adapter.name);
    expect(names).toEqual(['mine', 'shared']);
  });

  it('saves with Ctrl+S once used, asking for a name first', () => {
    make();
    host.querySelector('.tcw-grid-cell')!.dispatchEvent(new Event('pointerdown'));
    const event = new KeyboardEvent('keydown', { key: 's', ctrlKey: true, cancelable: true });
    document.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(host.querySelector('.tcw-name-prompt')!.closest('.tcw-modal-backdrop')!.hasAttribute('hidden')).toBe(false);
  });
});

describe('ChartWidgetGrid arrangements', () => {
  const eight = Array.from({ length: 9 }, (_, i) => ({ symbol: `S${i + 1}` }));

  it('has one arrangement button on its bar, showing the one in use', () => {
    make();
    expect(host.querySelectorAll('.tcw-grid-bar .tcw-grid-layout-btn')).toHaveLength(1);
    expect(layoutButton().getAttribute('aria-label')).toBe('Chart layout: 2 charts, 2 across and 1 down');
    grid.setLayout('1+2');
    expect(layoutButton().getAttribute('aria-label')).toBe('Chart layout: 3 charts, one large on the left');
    expect(layoutButton().querySelectorAll('svg rect')).toHaveLength(3);
  });

  it('puts the arrangement before the charts’ tabs, which narrow would push it off the bar', () => {
    make({ layout: '3x3' });
    const bar = host.querySelector<HTMLElement>('.tcw-grid-bar')!;
    const parts = [...bar.children];
    const layout = parts.findIndex((el) => el.querySelector('.tcw-grid-layout-btn'));
    const tabs = parts.findIndex((el) => el.classList.contains('tcw-grid-tabs'));
    expect(layout).toBeGreaterThanOrEqual(0);
    expect(layout).toBeLessThan(tabs);
  });

  it('opens a picker of the arrangements offered, the one in use checked', () => {
    make({ layoutChoices: ['1x1', '1x2', '1+2', '3x3', 'nope' as never] });
    layoutButton().click();
    const items = [...host.querySelectorAll<HTMLButtonElement>('.tcw-grid-picker [role="menuitemradio"]')];
    expect(items.map((b) => b.dataset.layout)).toEqual(['1x1', '1x2', '1+2', '3x3']);
    expect(items.map((b) => b.getAttribute('aria-checked'))).toEqual(['false', 'true', 'false', 'false']);
    items[2].click();
    expect(grid.getLayout()).toBe('1+2');
    expect(host.querySelector<HTMLElement>('.tcw-grid-picker')!.hidden).toBe(true);
  });

  it('puts each chart in its place, a large one over several cells', () => {
    make({ layout: '1+2' });
    expect(cellAreas()).toEqual(['1 / 1 / span 2 / span 1', '1 / 2 / span 1 / span 1', '2 / 2 / span 1 / span 1']);
    grid.setLayout('2/1');
    expect(cellAreas()).toEqual(['1 / 1 / span 1 / span 1', '1 / 2 / span 1 / span 1', '2 / 1 / span 1 / span 2']);
    grid.setLayout('1/3');
    expect(cellAreas()).toEqual(['1 / 1 / span 1 / span 3', '2 / 1 / span 1 / span 1', '2 / 2 / span 1 / span 1', '2 / 3 / span 1 / span 1']);
    grid.setLayout('2x2');
    expect(cellAreas()[3]).toBe('2 / 2 / span 1 / span 1');
  });

  it('grows to nine charts and back, keeping the ones it put away', async () => {
    make({ layout: '3x3', cells: eight });
    expect(symbols()).toHaveLength(9);
    charts()[8].drawings = ['kept'];
    grid.setLayout('2+1');
    expect(symbols()).toEqual(['S1', 'S2', 'S3']);
    expect(grid.captureLayout().cells).toHaveLength(9);
    grid.setLayout('2x4');
    expect(symbols()).toHaveLength(8);
    grid.setLayout('3x3');
    await nextFrame();
    expect(symbols()[8]).toBe('S9');
    expect(charts()[8].drawings).toEqual(['kept']);
  });

  it('saves and reads back the new arrangements', async () => {
    make({ layout: '1/3' });
    const content = grid.getLayoutContent();
    expect(readGridLayout(JSON.parse(content))?.layout).toBe('1/3');
    for (const layout of ['1x4', '4x1', '2x4', '3x3', '1+2', '2+1', '1/2', '2/1', '1+3']) {
      expect(readGridLayout({ v: 1, kind: 'grid', layout, cells: [] })?.layout).toBe(layout);
    }
    expect(readGridLayout({ v: 1, kind: 'grid', layout: '4x4', cells: [] })).toBeNull();
    grid.setLayout('1x1');
    await expect(grid.applyLayoutContent(content)).resolves.toBe(true);
    expect(grid.getLayout()).toBe('1/3');
  });
});

describe('ChartWidgetGrid replay', () => {
  it('replays the other charts to the same time, when asked to', () => {
    make({ layout: '1x2', sync: { replay: true } });
    const [a, b] = charts();
    a.emit('replayStep', { barIndex: 1, time: 200, until: 300 });
    expect(b.replay).toEqual(['start 1']);
    a.emit('replayStep', { barIndex: 2, time: 300, until: 400 });
    expect(b.replay).toEqual(['start 1', 'seek 400']);
    a.emit('replayState', { state: 'stopped' });
    expect(b.replay.at(-1)).toBe('stop');
    expect(a.replay).toEqual([]);
  });

  it('does not relay a step that only carried a replay over to new bars', () => {
    make({ layout: '1x2', sync: { replay: true } });
    const [a, b] = charts();
    a.emit('replayStep', { barIndex: 1, time: 200, until: 300 });
    // The cell's own interval changed: its replay is at the same time on the new bars.
    a.emit('replayStep', { barIndex: 24, time: 250, until: 290, cause: 'series' });
    expect(b.replay).toEqual(['start 1']);
  });

  it('leaves the others alone without replay in sync', () => {
    make({ layout: '1x2' });
    const [a, b] = charts();
    a.emit('replayStep', { barIndex: 1, time: 200, until: 300 });
    expect(b.replay).toEqual([]);
    expect(syncButton('Replay')).toBeTruthy();
  });
});

describe('ChartWidgetGrid replay, a chart going away', () => {
  it('doesn’t end the others’ replay', () => {
    make({ layout: '1x2', sync: { replay: true } });
    const [a, b] = charts();
    a.replaying = true; // the one replaying stays
    a.emit('replayStep', { barIndex: 1, time: 200, until: 300 });
    expect(b.replay).toEqual(['start 1']);
    grid.setLayout('1x1'); // the second goes, saying its replay stopped
    expect(a.replay).toEqual([]);
  });
});

describe('ChartWidgetGrid look', () => {
  it('puts a look on every chart and on its bar, and on charts it adds later', () => {
    make({ layout: '1x2' });
    grid.setUI('terminal');
    const roots = () => [...host.querySelectorAll<HTMLElement>('.tcw-grid-cell .tcw-root')];
    expect(roots().map((r) => r.dataset.tcwUi)).toEqual(['terminal', 'terminal']);
    expect(host.querySelector<HTMLElement>('.tcw-grid')!.dataset.tcwUi).toBe('terminal');
    grid.setLayout('2x2');
    expect(roots().map((r) => r.dataset.tcwUi)).toEqual(['terminal', 'terminal', 'terminal', 'terminal']);
  });

  it('takes the look from its widget options, and keeps its own copy of a look', () => {
    make({ layout: '1x2', widget: { watchlist: false, ui: 'capsule' } });
    const roots = () => [...host.querySelectorAll<HTMLElement>('.tcw-grid-cell .tcw-root')];
    expect(host.querySelector<HTMLElement>('.tcw-grid')!.dataset.tcwUi).toBe('capsule');
    expect(roots().map((r) => r.dataset.tcwUi)).toEqual(['capsule', 'capsule']);
    expect(grid.getUI().preset).toBe('capsule');

    const theme: { preset: 'terminal' | 'studio' } = { preset: 'terminal' };
    grid.setUI(theme);
    theme.preset = 'studio';
    grid.setLayout('2x2');
    expect(roots().map((r) => r.dataset.tcwUi)).toEqual(['terminal', 'terminal', 'terminal', 'terminal']);
    expect(grid.getUI().preset).toBe('terminal');
  });
});

describe('ChartWidgetGrid — narrow (a phone)', () => {
  const tabs = () => [...host.querySelectorAll<HTMLButtonElement>('.tcw-grid-tabs button')];

  it('has a tab per chart naming its symbol and interval, the active one pressed', () => {
    make({ layout: '2x2' });
    expect(tabs().map((t) => t.textContent)).toEqual(['AAA · 5m', 'BBB · 5m', 'CCC · 5m', 'DDD · 5m']);
    expect(tabs().map((t) => t.getAttribute('aria-pressed'))).toEqual(['true', 'false', 'false', 'false']);
  });

  it('a tab makes its chart the active one, the one a narrow grid shows', () => {
    make({ layout: '2x2' });
    tabs()[2].click();
    expect(grid.getActiveIndex()).toBe(2);
    expect(tabs()[2].getAttribute('aria-pressed')).toBe('true');
    const cells = [...host.querySelectorAll('.tcw-grid-cell')];
    expect(cells.map((c) => c.classList.contains('tcw-grid-cell-current'))).toEqual([false, false, true, false]);
  });

  it('follows a chart’s symbol and the grid’s shape', async () => {
    make({ layout: '1x2' });
    await grid.getWidget(1)!.setSymbol('ZZZ');
    expect(tabs()[1].textContent).toBe('ZZZ · 5m');
    grid.setLayout('1x3');
    expect(tabs()).toHaveLength(3);
  });
});


it('reports the exact chart changing symbol to a static-data grid host', async () => {
  const changes: [unknown,string][]=[];
  make({layout:'1x2',sync:{symbol:false},onChartSymbolChange:(widget,symbol)=>changes.push([widget,symbol])});
  const [first,second]=grid.getWidgets();
  await second.setSymbol('DDD');
  expect(changes).toEqual([[second,'DDD']]);
  expect(first.getSymbol()).toBe('AAA');
});


it('notifies a static host when a parked cell finishes restoring', async () => {
  const restored: number[]=[];
  make({layout:'1x2',sync:{symbol:false},onChartUnpark:(_widget,index)=>restored.push(index)});
  grid.setLayout('1x1');
  grid.setLayout('1x2');
  await nextFrame();await nextFrame();
  expect(restored).toEqual([1]);
});

describe('shared toolbar symbol sync', () => {
  it('replaces info, syncs only symbols from the active chart and persists the toggle', async () => {
    make({ bar: false, sharedToolbar: true, symbolSyncInToolbar: true, layouts: false, cells: [{ symbol: 'AAA', timeframe: '1m' }, { symbol: 'BBB', timeframe: '5m' }] });
    const activeToolbar = () => host.querySelector<HTMLElement>('.tcw-grid-active-toolbar .tcw-toolbar')!;
    const toggle = () => activeToolbar().querySelector<HTMLButtonElement>('[data-role="symbolSync"]')!;
    const names = () => grid.getWidgets().map(w => w.getSymbol());
    const intervals = () => grid.getWidgets().map(w => w.getTimeframe());
    const originalIntervals = intervals();
    expect(toggle().previousElementSibling?.getAttribute('data-role')).toBe('symbol');
    expect(activeToolbar().querySelector('[data-role="symbolInfo"]')).toBeNull();
    expect(toggle().getAttribute('aria-pressed')).toBe('false');
    grid.setActive(1);
    toggle().click();
    expect(names()).toEqual(['BBB','BBB']);
    expect(intervals()).toEqual(originalIntervals);
    expect(toggle().getAttribute('aria-pressed')).toBe('true');
    await grid.getWidgets()[0].setSymbol('CCC');
    expect(names()).toEqual(['CCC','CCC']);
    expect(intervals()).toEqual(originalIntervals);
    const saved = grid.captureLayout();
    toggle().click();
    await grid.getWidgets()[1].setSymbol('DDD');
    expect(names()).toEqual(['CCC','DDD']);
    await grid.restoreLayout(saved);
    expect(toggle().getAttribute('aria-pressed')).toBe('true');
    expect(names()).toEqual(['CCC','CCC']);
    grid.setLayout('2x2');
    expect(names()).toEqual(['CCC','CCC','CCC','CCC']);
    expect(activeToolbar().querySelectorAll('[data-role="symbolSync"]')).toHaveLength(1);
    grid.setActive(2);
    expect(toggle().getAttribute('aria-pressed')).toBe('true');
  });
});

describe('shared drawing controls', () => {
  it('remembers palette choices for new drawings across charts and sessions', () => {
    const options = { sharedDrawingTools: true, sharedDrawingToolsStorageKey: 'fixture:palette', layouts: false } as const;
    make(options);
    const color = host.querySelector<HTMLInputElement>('input.tcw-style-picker')!;
    color.value = '#e8505b';
    color.dispatchEvent(new Event('input', { bubbles: true }));
    host.querySelector<HTMLButtonElement>('.tcw-style-width[data-width="3"]')!.click();
    host.querySelector<HTMLButtonElement>('.tcw-style-dash[data-linestyle="dashed"]')!.click();
    const expected = { color: '#e8505b', lineWidth: 3, lineStyle: 'dashed' };
    expect(charts()[1].getDrawingStyle()).toMatchObject(expected);
    grid.destroy();
    make(options);
    grid.setLayout('1x3');
    for (const chart of charts()) expect(chart.getDrawingStyle()).toMatchObject(expected);
  });
  it('remembers the colour chosen on a selected drawing for new drawings of that tool, other panes and a reopened grid', () => {
    const options = { sharedDrawingTools: true, layouts: false } as const;
    make(options);
    const chart = charts()[0];
    chart.drawings = [{ id: 'd1', type: 'horizontalLine', style: { color: '#4c8dff' } }, { id: 'd2', type: 'horizontalLine', style: { color: '#4c8dff' } }];
    chart.selectedDrawingIds = ['d1'];
    const widget = grid.getWidget(0)!;
    const selection = (widget as unknown as { drawingEdit: { selectionToolbar: { callbacks: { onStyle(patch: Partial<DrawingStyle>): void } } } }).drawingEdit.selectionToolbar;
    selection.callbacks.onStyle({ color: '#e8505b' });
    expect(chart.drawings[0]).toMatchObject({ style: { color: '#e8505b' } });
    expect(chart.drawings[1]).toMatchObject({ style: { color: '#4c8dff' } });
    chart.setDrawingTool('horizontalLine');
    expect(charts().map(c => c.getDrawingStyle().color)).toEqual(['#e8505b', '#e8505b']);
    grid.destroy();
    make(options);
    charts()[0].setDrawingTool('horizontalLine');
    expect(charts().every(c => c.getDrawingStyle().color === '#e8505b')).toBe(true);
    charts()[0].setDrawingTool('trendLine');
    expect(charts().every(c => c.getDrawingStyle().color === '#4c8dff')).toBe(true);
  });
  it('shares selection across different symbols and clears every pane after completion', () => {
    make({ sharedDrawingTools: true, layouts: false });
    charts()[0].setDrawingTool('trendLine');
    expect(charts().map(c => c.tool)).toEqual(['trendLine', 'trendLine']);
    grid.setActive(1);
    charts()[1].setDrawingTool(null);
    expect(charts().map(c => c.tool)).toEqual([null, null]);
    expect(charts().map(c => c.drawings)).toEqual([[], []]);
  });
  it('persists active tool, magnet, remembered strength and stay across new grids', () => {
    const options = { sharedDrawingTools: true, sharedDrawingToolsStorageKey: 'fixture:draw', layouts: false } as const;
    make(options);
    charts()[0].setDrawingTool('horizontalLine');
    const widget = grid.getWidget(0)!;
    (widget as unknown as { setMagnetStrength(s: 'strong'): void }).setMagnetStrength('strong');
    (widget as unknown as { handleToggleMagnet(): void }).handleToggleMagnet();
    (widget as unknown as { handleToggleStayInDrawing(): void }).handleToggleStayInDrawing();
    expect(grid.getWidget(1)!.getDrawingControls()).toMatchObject({tool:'horizontalLine',magnet:'off',magnetStrength:'strong',stay:true});
    expect(grid.getWidget(1)!.getDrawingControls().recentTools).toContain('horizontalLine');
    grid.destroy();
    make(options);
    expect(charts().map(c=>c.tool)).toEqual(['horizontalLine','horizontalLine']);
    expect(charts().every(c=>c.stay)).toBe(true);
    (grid.getWidget(1)! as unknown as { handleToggleMagnet(): void }).handleToggleMagnet();
    expect(charts().map(c=>c.magnet)).toEqual(['strong','strong']);
    grid.setLayout('1x3');
    expect(charts().every(c=>c.tool==='horizontalLine'&&c.magnet==='strong'&&c.stay)).toBe(true);
    charts()[1].setDrawingTool(null);
    grid.destroy();
    make(options);
    expect(charts().every(c=>c.tool===null)).toBe(true);
    expect(grid.getWidgets().every(w=>w.getDrawingControls().recentTools.includes('horizontalLine'))).toBe(true);
  });
  it('does not share tools without the shared drawing toolbar', () => {
    make({ layouts: false });
    charts()[0].setDrawingTool('trendLine');
    expect(charts()[1].tool).toBeNull();
  });
});

it('shares chart settings and restores them in new panes and new grids', () => {
  const options = { sharedSettingsStorageKey: 'fixture:chart-settings', layouts: false } as const;
  make(options);
  grid.getWidget(1)!.setSettings({ gridVisible: false, alignAxisLabels: false });
  expect(grid.getWidget(0)!.getSettings()).toMatchObject({ gridVisible: false, alignAxisLabels: false });
  grid.setLayout('1x3');
  expect(grid.getWidget(2)!.getSettings()).toMatchObject({ gridVisible: false, alignAxisLabels: false });
  grid.destroy();
  make(options);
  expect(grid.getWidget(0)!.getSettings()).toMatchObject({ gridVisible: false, alignAxisLabels: false });
  grid.getWidget(0)!.setSettings({ alignAxisLabels: true });
  expect(grid.getWidget(1)!.getSettings()).toMatchObject({ gridVisible: false, alignAxisLabels: true });
});

it('keeps appearance previews local and remembers confirmed colors per theme', () => {
  const options = { sharedSettingsStorageKey: 'fixture:appearance', layouts: false } as const;
  make(options);
  const widget = grid.getWidget(0)!;
  const settings = (widget as unknown as { chartSettings: {
    showSettings(dialog: { isOpen(): boolean; open(): void }, tab?: string, how?: { live?: boolean }): void;
    endSettingsEdit(keep: boolean): void;
    changeStyle(patch: ChartStyleOverridesPatch): void;
  } }).chartSettings;
  const dialog = { isOpen: () => false, open() {} };
  settings.showSettings(dialog);
  settings.changeStyle({ 'background.color': '#111111' });
  expect(charts()[1].userOverrides['background.color']).toBeUndefined();
  settings.endSettingsEdit(false);
  expect(charts()[1].userOverrides['background.color']).toBeUndefined();
  settings.showSettings(dialog);
  settings.changeStyle({ 'background.color': '#222222' });
  settings.endSettingsEdit(true);
  expect(charts()[1].userOverrides['background.color']).toBe('#222222');
  // Without OK and Cancel each colour is kept, and shown on the other charts, as it is picked.
  settings.showSettings(dialog, undefined, { live: true });
  settings.changeStyle({ 'background.color': '#333333' });
  expect(charts()[1].userOverrides['background.color']).toBe('#333333');
  settings.changeStyle({ 'background.color': '#222222' });
  settings.endSettingsEdit(true);
  grid.destroy();
  make(options);
  expect(charts()[0].userOverrides['background.color']).toBe('#222222');
});

it('captures and restores independent pane legend preferences, including parked panes', async () => {
    make({ sharedDrawingTools: true, layouts: false });
    grid.getWidget(0)!.setIndicatorLegendCollapsed(true);
    grid.getWidget(1)!.setIndicatorLegendCollapsed(false);
    const saved = grid.captureLayout();
    expect(saved.cells.map(c => c.indicatorLegendCollapsed)).toEqual([true, false]);
    grid.getWidget(0)!.setIndicatorLegendCollapsed(false);
    grid.getWidget(1)!.setIndicatorLegendCollapsed(true);
    await grid.restoreLayout(saved);
    expect(grid.getWidgets().map(w => w.isIndicatorLegendCollapsed())).toEqual([true, false]);
    grid.setLayout('1x1');
    expect(grid.captureLayout().cells.map(c => c.indicatorLegendCollapsed)).toEqual([true,false]);
});

it('shows only the active chart selection toolbar when drawing controls are shared', () => {
  make({ sharedToolbar: true, sharedDrawingTools: true, layouts: false });
  const selection = { id: 'line', type: 'horizontalLine', style: { color: '#e8505b', lineWidth: 1, lineStyle: 'solid' }, anchors: [] };
  for (const chart of charts()) {
    chart.drawings = [structuredClone(selection)];
    chart.selectedDrawingIds = ['line'];
    Object.assign(chart, { isDrawingShown: () => true, getDrawingRect: () => ({ x: 10, y: 20, width: 200, height: 1 }) });
    chart.emit('drawingSelect');
  }
  const visible = () => [...host.querySelectorAll<HTMLElement>('.tcw-sel-toolbar:not([hidden])')];
  expect(visible()).toHaveLength(1);
  const first = visible()[0];
  grid.setActive(1);
  expect(visible()).toHaveLength(1);
  expect(visible()[0]).not.toBe(first);
  charts()[1].selectedDrawingIds = [];
  charts()[1].emit('drawingSelect');
  expect(visible()).toHaveLength(0);
  grid.setActive(0);
  expect(visible()).toEqual([first]);
});
