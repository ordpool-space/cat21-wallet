/** Types for the record of the browser, read by `browser-record.spec.ts`. */
export type BrowserEvent =
  | { at: string; kind: 'memory'; availableMb: number; swapUsedMb: number }
  | { at: string; kind: 'starting' | 'started' | 'closing' | 'killed' | 'other' }
  | { at: string; kind: 'ended'; code: string; signal: string }
  | { at: string; kind: 'message'; severity: string; source: string }
  | { at: string; kind: 'fault'; what: string };

export function browserEvent(line: string, at: string): BrowserEvent | null;
export function memoryEvent(meminfo: string, at: string): BrowserEvent;
export function reportLines(events: BrowserEvent[], kernelLog: string): string[];
