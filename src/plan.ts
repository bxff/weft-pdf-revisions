import type { Page } from "./relay";

// An undecided page must not silently become a skipped page on save.
export type Choice = number | null | undefined;
export type Mark = Page & { position: number };

export function markedPages(pages: Page[]): Mark[] {
  return pages.map((page, position) => ({ ...page, position })).filter((page) => page.marked);
}

export function suggest(
  pages: Page[],
  original: (string | undefined)[],
  revision: (string | undefined)[],
): Choice[] {
  // Include unmarked pages when checking for ambiguous or repeated backgrounds.
  return markedPages(pages).map(({ fileIndex }) => {
    if (fileIndex === null || pages.filter((p) => p.fileIndex === fileIndex).length !== 1) return;
    const key = original[fileIndex];
    if (!key || original.indexOf(key) !== original.lastIndexOf(key)) return;
    const target = revision.indexOf(key);
    if (target >= 0 && target === revision.lastIndexOf(key)) return target;
  });
}

export function destinations(pages: Page[], choices: Choice[], count: number): (number | null)[] {
  const assigned = new Set<number>();
  const marked = markedPages(pages);
  if (marked.length !== choices.length) throw new Error("Compare the drafts again.");
  const result = pages.map((): number | null => null);
  marked.forEach(({ position }, index) => {
    const target = choices[index];
    if (target === null) return;
    if (target === undefined || !Number.isInteger(target) || target < 0 || target >= count)
      throw new Error("Choose a destination or skip each page with notes.");
    if (assigned.has(target)) throw new Error("Choose a different destination for each page.");
    assigned.add(target);
    result[position] = target;
  });
  return result;
}
