import { describe, expect, it } from 'vitest';
import { ascii, EscPos, paperStatus, wrap } from '../src/escpos';

const text = (b: Buffer) => b.toString('latin1');

describe('ESC/POS', () => {
  it('prints plain ASCII: accents dropped, symbols spelled out', () => {
    expect(ascii('Chloé × 2 — “crème brûlée”…')).toBe('Chloe x 2 - "creme brulee"...');
    expect(ascii('Smørrebrød · €5')).toBe('Smorrebrod - EUR5');
    expect(ascii('辣')).toBe('?');
  });

  it('wraps at spaces and splits words longer than a line', () => {
    expect(wrap('Burger with extra pickles', 12)).toEqual(['Burger with', 'extra', 'pickles']);
    expect(wrap('Supercalifragilistic', 8)).toEqual(['Supercal', 'ifragili', 'stic']);
    expect(wrap('', 8)).toEqual(['']);
  });

  it('puts amounts flush right and wraps a long name before them', () => {
    const p = new EscPos(20)
      .row('2 x Lemonade', '$8.00')
      .row('1 x Very long dish name here', '$12.50');
    const lines = text(p.bytes()).slice(2).split('\n');
    expect(lines[0]).toBe('2 x Lemonade   $8.00');
    expect(lines[1]).toBe('1 x Very long');
    expect(lines[2]).toBe('dish name');
    expect(lines[3]).toBe('here          $12.50');
    expect(lines.slice(0, 4).every((l) => l.length <= 20)).toBe(true);
  });

  it('halves the width in large print, starts with ESC @ and ends with a cut', () => {
    const p = new EscPos(48).large(true);
    expect(p.width).toBe(24);
    const bytes = p.large(false).rule().cut().bytes();
    expect([...bytes.subarray(0, 2)]).toEqual([0x1b, 0x40]);
    expect([...bytes.subarray(-4)]).toEqual([0x1d, 0x56, 66, 3]);
    expect(text(bytes)).toContain('-'.repeat(48));
  });

  it('prints a picture row by row, and leaves out one that is not whole', () => {
    const data = Buffer.alloc(2 * 3, 0xff);
    const bytes = new EscPos(48).image({ width: 10, height: 3, data }).bytes();
    expect([...bytes.subarray(2, 10)]).toEqual([0x1d, 0x76, 0x30, 0, 2, 0, 3, 0]);
    expect(bytes.subarray(10)).toEqual(data);
    const cut = new EscPos(48).image({ width: 10, height: 4, data }).bytes();
    expect(cut).toHaveLength(2);
  });

  it('reads the paper sensor answer', () => {
    expect(paperStatus(0x12)).toBe('ok');
    expect(paperStatus(0x12 | 0x0c)).toBe('low');
    expect(paperStatus(0x12 | 0x60)).toBe('out');
  });
});
