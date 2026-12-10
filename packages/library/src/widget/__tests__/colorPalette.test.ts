// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { buildColorPalette, colorAlpha, COLOR_SWATCHES, colorInput, setColorInputValue } from '../settingsControls.js';
describe('shared color palette', () => {
  it('offers the palette, preserves opacity, and supports transparent and opaque colors', () => {
    const changed = vi.fn();
    const panel = buildColorPalette('rgba(76, 141, 255, 0.12)', changed);
    expect(panel.querySelectorAll('.tcw-palette-swatch').length).toBeGreaterThanOrEqual(COLOR_SWATCHES.length);
    panel.querySelector<HTMLButtonElement>('[data-color="#ffffff"]')!.click();
    expect(changed).toHaveBeenLastCalledWith('rgba(255, 255, 255, 0.12)');
    const alpha = panel.querySelector<HTMLInputElement>('input[type=range]')!;
    alpha.value = '0'; alpha.dispatchEvent(new Event('input'));
    expect(changed).toHaveBeenLastCalledWith('rgba(255, 255, 255, 0)');
    alpha.value = '100'; alpha.dispatchEvent(new Event('input'));
    expect(changed).toHaveBeenLastCalledWith('rgba(255, 255, 255, 1)');
    const hex = panel.querySelector<HTMLInputElement>('.tcw-palette-hex')!;
    hex.value = '#123456'; hex.dispatchEvent(new Event('change'));
    expect(changed).toHaveBeenLastCalledWith('#123456');
    expect(colorAlpha('#12345680')).toBeCloseTo(128 / 255);
  });
  it('keeps the native input event and programmatic swatch sync compatible', () => {
    const changed = vi.fn();
    const input = colorInput('#123456', changed);
    setColorInputValue(input, 'rgba(5, 6, 7, 0.5)');
    expect(input.value).toBe('#050607');
    input.value = '#abcdef'; input.dispatchEvent(new Event('input'));
    expect(changed).toHaveBeenLastCalledWith('#abcdef');
  });
});
