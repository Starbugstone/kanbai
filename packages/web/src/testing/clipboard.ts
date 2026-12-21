import { vi } from 'vitest';

/**
 * A rich clipboard (`navigator.clipboard.write` with `ClipboardItem`) that keeps what is written,
 * each type as text. `refuse` makes every write throw it, as a browser that denies the clipboard.
 * Undo with `vi.unstubAllGlobals()`.
 */
export function stubClipboard(refuse?: Error): { written: Record<string, string>[] } {
  const written: Record<string, string>[] = [];
  class FakeClipboardItem {
    constructor(readonly items: Record<string, Promise<Blob>>) {}
  }
  vi.stubGlobal('ClipboardItem', FakeClipboardItem);
  const write = vi.fn(async (items: FakeClipboardItem[]) => {
    if (refuse !== undefined) throw refuse;
    for (const item of items) {
      const entries = await Promise.all(
        Object.entries(item.items).map(async ([type, blob]) => [type, await (await blob).text()]),
      );
      written.push(Object.fromEntries(entries) as Record<string, string>);
    }
  });
  Object.defineProperty(navigator, 'clipboard', { value: { write }, configurable: true });
  return { written };
}
