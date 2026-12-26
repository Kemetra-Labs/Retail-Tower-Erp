/** The band list the composed slips (cash return, shift) add their rules and lines to. */
import type { Band, BandAlign } from './template-engine.js';

export class BandList {
  readonly bands: Band[] = [];

  rule(char: '=' | '-' | '#'): void {
    this.bands.push({ kind: 'rule', char });
  }

  text(text: string, align: BandAlign, emphasis = false): void {
    this.bands.push({ kind: 'text', text, align, emphasis });
  }
}
