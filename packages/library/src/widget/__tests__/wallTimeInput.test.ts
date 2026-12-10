// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { createWallTimeInput, formatWallTimeInput, parseWallTimeInput, readWallTimeInput, writeWallTimeInput } from '../wallTimeInput.js';
describe('host wall clock formats', () => {
  it('round trips explicit date and clock formats independent of browser locale', () => {
    for (const [format, expected] of [['dmy-dot','09.12.2026'],['dmy-slash','09/12/2026'],['mdy-slash','12/09/2026'],['ymd-dash','2026-12-09']] as const) {
      expect(formatWallTimeInput('2026-12-09',format)).toBe(expected);
      expect(parseWallTimeInput(expected,'date',format)).toBe('2026-12-09');
    }
    expect(formatWallTimeInput('13:55','12h')).toBe('01:55 PM');
    expect(parseWallTimeInput('12:00 AM','time','12h')).toBe('00:00');
    expect(parseWallTimeInput('12:00 PM','time','12h')).toBe('12:00');
    expect(parseWallTimeInput('13:55','time','24h')).toBe('13:55');
    expect(parseWallTimeInput('31.02.2026','date','dmy-dot')).toBeNull();
    expect(parseWallTimeInput('25:00','time','24h')).toBeNull();
  });
  it('renders host formatted inputs but returns canonical values to date consumers', () => {
    const prefs = { dateFormat:'dmy-dot', timeFormat:'24h' } as const;
    const date = createWallTimeInput('date','2026-12-09',prefs);
    const time = createWallTimeInput('time','13:55',prefs);
    expect(date.value).toBe('09.12.2026'); expect(time.value).toBe('13:55');
    writeWallTimeInput(date,'2026-12-10'); expect(readWallTimeInput(date)).toBe('2026-12-10');
    time.value='99:00'; time.dispatchEvent(new Event('change'));
    expect(readWallTimeInput(time)).toBeNull(); expect(time.getAttribute('aria-invalid')).toBe('true');
    expect(createWallTimeInput('date','2026-12-09').type).toBe('date');
  });
});
