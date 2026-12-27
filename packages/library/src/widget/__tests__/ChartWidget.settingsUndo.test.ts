// @vitest-environment jsdom
import { describe, beforeAll, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { preloadDialogs } from '../widgetDialogs.js';
import type { ChartOptions } from '@tradecanvas/commons';

type Step = { undo: () => void; redo: () => void; subject?: string };

/** Stand-in for the canvas-backed Chart: records undo steps and the setters the widget calls. */
class FakeChart {
  static last: FakeChart;
  steps: Step[] = [];
  calls: [string, unknown][] = [];
  chartType = 'candlestick';
  constructor(_host: HTMLElement, public options: ChartOptions) {
    FakeChart.last = this;
    return new Proxy(this, {
      get: (target, key, receiver) => {
        if (key in target) return Reflect.get(target, key, receiver);
        return (arg: unknown) => { if (typeof key === 'string' && key.startsWith('set')) target.calls.push([key, arg]); };
      },
    });
  }
  on(): void {}
  recordUndo(step: Step): void { this.steps.push(step); }
  setChartType(type: string): void { this.chartType = type; }
  getTheme() { return { background: '#000', grid: '#111' }; }
  isAutoScale(): boolean { return true; }
  /** The scale's flip, as the chart keeps it: the widget reads it back. */
  inverted = false;
  setInvertScale(on: boolean): void { this.calls.push(['setInvertScale', on]); this.inverted = on; }
  isInvertScale(): boolean { return this.inverted; }
  getData(): unknown[] { return []; }
  getDrawings(): unknown[] { return []; }
  getIndicatorPanes(): unknown[] { return []; }
  getActiveIndicators(): unknown[] { return []; }
  getPlotRect() { return { x: 0, y: 0, width: 600, height: 300 }; }
  getLegendBottom(): number { return 40; }
  isTimeAligned(): boolean { return true; }
  isTimeframeAllowed(): boolean { return true; }
  getOrders(): unknown[] { return []; }
  getPositions(): unknown[] { return []; }
  getFills(): unknown[] { return []; }
  getRequiredSymbols(): string[] { return []; }
  getSymbolInfo(): null { return null; }
  formatPrice(v: number): string { return v.toFixed(2); }
}

vi.mock('../../Chart.js', () => ({ Chart: FakeChart }));

const { ChartWidget } = await import('../ChartWidget.js');

let host: HTMLDivElement;
let widget: InstanceType<typeof ChartWidget>;

beforeEach(() => {
  localStorage.clear();
  host = document.createElement('div');
  document.body.appendChild(host);
  widget = new ChartWidget(host, { symbol: 'AAA', symbols: ['AAA'] });
});

afterEach(() => {
  widget.destroy();
  document.querySelectorAll('.tcw-portal').forEach((p) => p.remove());
  host.remove();
});

const calls = (name: string) => FakeChart.last.calls.filter(([n]) => n === name).map(([, v]) => v);
const openSettings = () => (widget as unknown as { chartSettings: { openSettings(): void } }).chartSettings.openSettings();
const tab = (name: string) => document.querySelector<HTMLButtonElement>(`[role="tab"][data-tab="${name}"]`)!.click();
const footer = (act: string) => document.querySelector<HTMLButtonElement>(`.tcw-set .tcw-modal-footer [data-act="${act}"]`)!;
const menuItem = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((b) => b.textContent === text)!;
/** The grid as the widget's own setting: back on, the way a shortcut or the host would. */
const toggleGrid = (on: boolean) => (widget as unknown as { chartSettings: { applySettings(p: object): void } }).chartSettings.applySettings({ gridVisible: on });
/** The grid's own switch, "Show" in the Grid lines section. */
const gridToggle = () => document.querySelector<HTMLButtonElement>('.tcw-settings-section[aria-label="Grid lines"] button[aria-label="Show"]')!;
const toggleFor = (label: string) => [...document.querySelectorAll<HTMLElement>('.tcw-settings-row')]
  .find((r) => r.querySelector('.tcw-settings-label')?.textContent === label)!
  .querySelector<HTMLButtonElement>('.tcw-toggle')!;

// The dialogs load their code when first opened; here it is in up front, so each opens at once.
beforeAll(preloadDialogs);

describe('ChartWidget settings undo', () => {
  it('records what the settings changed as one step on OK, and undoes and redoes it', () => {
    openSettings();
    tab('appearance');
    gridToggle().click();
    gridToggle().click();
    gridToggle().click();
    expect(calls('setGridVisible')).toEqual([false, true, false]);
    expect(FakeChart.last.steps).toHaveLength(0); // still open: nothing recorded yet
    footer('ok').click();
    expect(FakeChart.last.steps).toHaveLength(1);
    FakeChart.last.steps[0].undo();
    expect(calls('setGridVisible').at(-1)).toBe(true);
    FakeChart.last.steps[0].redo();
    expect(calls('setGridVisible').at(-1)).toBe(false);
    expect(FakeChart.last.steps).toHaveLength(1); // undo and redo record nothing
  });

  it('puts back on Cancel only what the settings changed, and records nothing', () => {
    openSettings();
    tab('appearance');
    gridToggle().click();
    const before = FakeChart.last.calls.length;
    footer('cancel').click();
    expect(FakeChart.last.calls.slice(before)).toEqual([['setGridVisible', true]]);
    expect(FakeChart.last.steps).toHaveLength(0);
  });

  it('leaves the chart as it is on a Cancel that changed nothing (a scale dragged by hand stays)', () => {
    openSettings();
    const before = FakeChart.last.calls.length;
    footer('cancel').click();
    expect(FakeChart.last.calls.slice(before)).toEqual([]);
    expect(FakeChart.last.steps).toHaveLength(0);
  });

  it('keeps one session when asked to open while open', () => {
    openSettings();
    tab('appearance');
    gridToggle().click();
    openSettings();
    footer('cancel').click();
    expect(calls('setGridVisible').at(-1)).toBe(true);
  });

  it('saves the look as a template, and applies it, from the Template menu', async () => {
    openSettings();
    tab('appearance');
    gridToggle().click();
    footer('template').click();
    menuItem('Save as template…').click();
    const prompt = [...document.querySelectorAll<HTMLFormElement>('.tcw-name-prompt')].find((f) => !f.closest('.tcw-modal-backdrop')!.hasAttribute('hidden'))!;
    const input = prompt.querySelector('input')!;
    input.value = 'No grid';
    input.dispatchEvent(new Event('input'));
    prompt.dispatchEvent(new Event('submit', { cancelable: true }));
    await Promise.resolve();
    footer('ok').click();
    toggleGrid(true);
    openSettings();
    footer('template').click();
    menuItem('No grid').click();
    expect(calls('setGridVisible').at(-1)).toBe(false);
  });

  it('records a shortcut’s change, and a reset as one step', () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyI', key: 'i', altKey: true, bubbles: true }));
    host.querySelector<HTMLElement>('.tcw-root')!.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyI', key: 'i', altKey: true, bubbles: true }));
    const invertSteps = FakeChart.last.steps.filter((s) => s.subject === 'settings:invertScale');
    expect(invertSteps.length).toBeGreaterThan(0);
    const before = calls('setInvertScale').length;
    invertSteps.at(-1)!.undo();
    expect(calls('setInvertScale').length).toBe(before + 1);
  });

  it('records a change of chart type', () => {
    (widget as unknown as { handleChartType(t: string): void }).handleChartType('line');
    expect(FakeChart.last.chartType).toBe('line');
    const step = FakeChart.last.steps.at(-1)!;
    expect(step.subject).toBe('chartType');
    step.undo();
    expect(FakeChart.last.chartType).toBe('candlestick');
    step.redo();
    expect(FakeChart.last.chartType).toBe('line');
  });
});

describe('settings opened by a host (`openSettings({ live })`)', () => {
  beforeAll(preloadDialogs);
  const dialog = () => document.querySelector<HTMLElement>('.tcw-set');
  const set = (patch: object) => (widget as unknown as { chartSettings: { changeFromDialog(p: object): void } }).chartSettings.changeFromDialog(patch);
  const kept = () => {
    const heard: unknown[] = [];
    widget.onSettingsChange((_settings, changed) => heard.push(changed));
    return heard;
  };

  it('has no OK or Cancel, keeps each change as it is made and is one undo step', () => {
    const heard = kept();
    widget.openSettings({ live: true });
    expect(dialog()!.querySelector('[data-act="ok"], [data-act="cancel"]')).toBeNull();
    expect(dialog()!.querySelector('[data-act="template"]')).not.toBeNull();
    const steps = FakeChart.last.steps.length;
    set({ invertScale: true });
    expect(heard).toHaveLength(1);
    set({ highLowLines: true });
    expect(heard).toHaveLength(2);
    dialog()!.querySelector<HTMLElement>('.tcw-modal-close:not(.tcw-modal-back)')!.click();
    expect(dialog()).toBeNull();
    expect(FakeChart.last.inverted).toBe(true);
    expect(FakeChart.last.steps).toHaveLength(steps + 1);
    FakeChart.last.steps.at(-1)!.undo();
    expect(FakeChart.last.inverted).toBe(false);
    expect(widget.getSettings().highLowLines).toBe(false);
  });

  it('keeps the changes on Escape and on a press outside', () => {
    widget.openSettings({ live: true });
    set({ invertScale: true });
    dialog()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(FakeChart.last.inverted).toBe(true);
    widget.openSettings({ live: true });
    set({ invertScale: false });
    const backdrop = dialog()!.parentElement!;
    backdrop.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    backdrop.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(dialog()).toBeNull();
    expect(FakeChart.last.inverted).toBe(false);
  });

  it('goes back to where it was opened from, keeping the changes', () => {
    const onBack = vi.fn();
    widget.openSettings({ live: true, onBack });
    set({ invertScale: true });
    dialog()!.querySelector<HTMLElement>('.tcw-modal-back')!.click();
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(dialog()).toBeNull();
    expect(FakeChart.last.inverted).toBe(true);
  });

  it('is as before without them: Escape cancels, and there is no back arrow', () => {
    widget.openSettings();
    expect(dialog()!.querySelector('.tcw-modal-back')).toBeNull();
    expect(dialog()!.querySelector('[data-act="ok"]')).not.toBeNull();
    set({ invertScale: true });
    dialog()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(FakeChart.last.inverted).toBe(false);
  });
});

describe('a chart whose bars are the host’s', () => {
  it('names the new symbol behind the bars after a switch', async () => {
    const names = () => FakeChart.last.calls.filter(([name]) => name === 'setWatermark').map(([, text]) => text);
    await widget.setSymbol('BBB');
    expect(names().at(-1)).toBe('BBB');
  });

  it('has the auto-scale switch in the corner only when asked', () => {
    expect(host.querySelector('.tcw-auto-corner')).toBeNull();
    const phone = document.createElement('div');
    document.body.appendChild(phone);
    const other = new ChartWidget(phone, { symbol: 'AAA', symbols: ['AAA'], autoScaleCorner: true });
    const button = phone.querySelector<HTMLElement>('.tcw-auto-corner')!;
    expect(button.getAttribute('aria-pressed')).toBe('true');
    button.click();
    expect(FakeChart.last.calls).toContainEqual(['setAutoScale', false]);
    other.destroy();
    phone.remove();
  });
});
