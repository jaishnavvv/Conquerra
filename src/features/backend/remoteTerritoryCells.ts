import { cellArea, cellToChildren, cellToParent, getResolution, isValidCell } from 'h3-js';

export type RemoteOwnedCellRow = {
  cell_id: string;
  owner_id: string;
  territory_name?: string | null;
  activity_color?: string;
  player_profiles?: { display_name: string } | null;
};

/** Expand legacy parents for display while letting stored r11 cells take precedence. */
export function expandRemoteTerritoryRows<T extends RemoteOwnedCellRow>(rows: T[]) {
  const directlyStoredChildren = new Set<string>();
  for (const row of rows) {
    try {
      if (isValidCell(row.cell_id) && getResolution(row.cell_id) >= 11) {
        directlyStoredChildren.add(getResolution(row.cell_id) === 11 ? row.cell_id : cellToParent(row.cell_id, 11));
      }
    } catch { /* Invalid remote cells are skipped below. */ }
  }

  const output: { row: T; cellId: string; areaM2: number }[] = [];
  for (const row of rows) {
    try {
      if (!isValidCell(row.cell_id)) continue;
      const resolution = getResolution(row.cell_id);
      if (resolution >= 11) {
        const cellId = resolution === 11 ? row.cell_id : cellToParent(row.cell_id, 11);
        output.push({ row, cellId, areaM2: cellArea(cellId, 'm2') });
        continue;
      }
      const children = cellToChildren(row.cell_id, 11);
      const remaining = children.filter((child) => !directlyStoredChildren.has(child));
      const remainingGeometry = remaining.reduce((sum, child) => sum + cellArea(child, 'm2'), 0);
      const occupied = children.filter((child) => directlyStoredChildren.has(child)).reduce((sum, child) => sum + cellArea(child, 'm2'), 0);
      const remainingArea = Math.max(0, cellArea(row.cell_id, 'm2') - occupied);
      for (const child of remaining) output.push({ row, cellId: child, areaM2: remainingGeometry ? remainingArea * cellArea(child, 'm2') / remainingGeometry : 0 });
    } catch { /* Invalid or incompatible remote indices are omitted. */ }
  }
  return output;
}
