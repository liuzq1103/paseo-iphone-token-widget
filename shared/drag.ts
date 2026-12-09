export interface DragItemLayout {
  y: number;
  height: number;
}

/**
 * Resolves the target insertion index for a dragged vertical list card using measured
 * `onLayout` bounds when available, falling back to cumulative heights.
 */
export function computeDragTargetIndex(
  orderedIds: readonly string[],
  layouts: Readonly<Record<string, DragItemLayout>>,
  fromIndex: number,
  dy: number,
  gap = 10,
): number {
  const len = orderedIds.length;
  if (len <= 1 || fromIndex < 0 || fromIndex >= len || !Number.isFinite(dy)) {
    return Math.max(0, Math.min(len - 1, fromIndex));
  }

  let fallbackY = 0;
  const spans = orderedIds.map((id) => {
    const measured = layouts[id];
    const h = measured && measured.height > 20 ? measured.height : 120;
    const y = measured && Number.isFinite(measured.y) ? measured.y : fallbackY;
    fallbackY += h + gap;
    return { y, height: h, center: y + h / 2 };
  });

  const active = spans[fromIndex];
  const draggedCenter = active.center + dy;

  let target = fromIndex;
  if (dy > 0) {
    for (let i = fromIndex + 1; i < len; i++) {
      if (draggedCenter > spans[i].center) target = i;
      else break;
    }
  } else if (dy < 0) {
    for (let i = fromIndex - 1; i >= 0; i--) {
      if (draggedCenter < spans[i].center) target = i;
      else break;
    }
  }
  return Math.max(0, Math.min(len - 1, target));
}

/** Applies an optimistic card ID order without dropping newly added items or duplicating entries. */
export function applyOrderIds<T extends { id: string }>(
  items: readonly T[],
  orderIds: readonly string[] | null,
): T[] {
  if (!orderIds || orderIds.length === 0) return [...items];
  const byId = new Map(items.map((item) => [item.id, item] as const));
  const out: T[] = [];
  const seen = new Set<string>();
  for (const id of orderIds) {
    const item = byId.get(id);
    if (item && !seen.has(id)) {
      seen.add(id);
      out.push(item);
    }
  }
  for (const item of items) {
    if (!seen.has(item.id)) {
      seen.add(item.id);
      out.push(item);
    }
  }
  return out;
}
