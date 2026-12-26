export interface ReadingPosition { offset: number; characterOffset?: number; pageIndex?: number; pageOffset?: number }
export interface ReadingParagraph { text: string; start: number; end: number }
export const READER_COLUMN_GAP = 52;
export function readingParagraphs(content: string): ReadingParagraph[] {
  let offset = 0;
  return content.split(/\n+/).map(text => text.trim()).filter(Boolean).map(text => { const start = offset; offset += text.length + 1; return { text, start, end: start + text.length }; });
}
export function paragraphAt(paragraphs: ReadingParagraph[], character: number): { index: number; offset: number } {
  if (!paragraphs.length) return { index: 0, offset: 0 };
  let low = 0, high = paragraphs.length - 1;
  while (low < high) { const mid = Math.ceil((low + high) / 2); if (paragraphs[mid].start <= character) low = mid; else high = mid - 1; }
  return { index: low, offset: Math.max(0, Math.min(paragraphs[low].text.length - 1, character - paragraphs[low].start)) };
}
export function pageFromOffset(offset: number, count: number): number { return Math.round(Math.max(0, Math.min(1, offset)) * Math.max(0, count - 1)); }
/** One deliberate gesture produces one turn, including macOS's long momentum tail. */
export class ReadingWheelGesture {
  private at = -Infinity;
  private x = 0;
  private y = 0;
  private fired = false;
  feed(deltaX: number, deltaY: number, deltaMode: number, now: number, height: number): -1 | 1 | null {
    if (now - this.at > 180) { this.x = this.y = 0; this.fired = false; }
    this.at = now;
    if (this.fired) return null;
    const factor = deltaMode === 1 ? 16 : deltaMode === 2 ? height : 1;
    this.x += deltaX * factor; this.y += deltaY * factor;
    const amount = Math.abs(this.x) >= Math.abs(this.y) ? this.x : this.y;
    if (Math.abs(amount) < 55) return null;
    this.fired = true; return amount > 0 ? 1 : -1;
  }
}
