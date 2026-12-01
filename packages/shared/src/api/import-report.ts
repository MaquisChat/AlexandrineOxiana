/** An import report's failures (the library's report, the wizard's report step): one item and why it was not imported. */
export interface ImportFailure {
  item: string;
  reason: string;
}

/** R393: failures by reason, in the order each reason first occurs, with their items in order (FR-701 ii: one function). */
export function failureGroups(failures: readonly ImportFailure[]): Array<{ reason: string; items: string[] }> {
  const groups = new Map<string, string[]>();
  for (const f of failures) {
    const items = groups.get(f.reason);
    if (items) items.push(f.item);
    else groups.set(f.reason, [f.item]);
  }
  return [...groups].map(([reason, items]) => ({ reason, items }));
}
