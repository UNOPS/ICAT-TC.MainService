/**
 * Carbon Market process-of-change relevance helpers.
 *
 * Relevance is chosen per process characteristic in the form, but it is
 * stored on each of the characteristic's cm_assessment_question rows (one per
 * guiding question). These helpers keep the save path and the score/report
 * read paths agreeing on a single value per characteristic.
 */

/** Relevance values as stored: 0 = Not relevant, 1 = Possibly relevant, 2 = Relevant. */
export const NOT_RELEVANT = 0;

export interface ProcessRelevanceResult {
  characteristic?: { id?: number };
  selectedSdg?: { id?: number };
  relevance?: number | string | null;
}

/**
 * Collect the submitted relevance per process characteristic from a save
 * payload. Outcome rows (which carry an SDG) and rows without a relevance are
 * ignored. If a characteristic appears more than once, the last value wins.
 */
export function collectProcessRelevance(
  results: ProcessRelevanceResult[],
): Map<number, number> {
  const byCharacteristic = new Map<number, number>();
  for (const res of results ?? []) {
    const characteristicId = res?.characteristic?.id;
    if (characteristicId === undefined || characteristicId === null) continue;
    if (res.selectedSdg?.id !== undefined && res.selectedSdg?.id !== null)
      continue;
    if (res.relevance === undefined || res.relevance === null) continue;
    if (typeof res.relevance === 'string' && res.relevance.trim() === '')
      continue;
    const relevance = Number(res.relevance);
    if (!Number.isInteger(relevance)) continue;
    byCharacteristic.set(characteristicId, relevance);
  }
  return byCharacteristic;
}

export interface ProcessRelevanceRow {
  id: number;
  relevance?: number | string | null;
  editedOn?: Date | string | null;
}

function editedTime(row: ProcessRelevanceRow): number {
  if (!row.editedOn) return Number.NEGATIVE_INFINITY;
  const t = new Date(row.editedOn).getTime();
  return Number.isNaN(t) ? Number.NEGATIVE_INFINITY : t;
}

/**
 * The relevance of a characteristic, taken from its most recently edited row
 * (ties broken by highest id). This is the row the CM form displays, since it
 * loads rows ordered by editedOn DESC, id DESC. Rows without a relevance are
 * skipped. Returns undefined if no row has one.
 */
export function latestRelevance(
  rows: ProcessRelevanceRow[],
): number | undefined {
  let best: ProcessRelevanceRow | undefined;
  for (const row of rows ?? []) {
    if (row?.relevance === undefined || row?.relevance === null) continue;
    if (
      !best ||
      editedTime(row) > editedTime(best) ||
      (editedTime(row) === editedTime(best) && row.id > best.id)
    ) {
      best = row;
    }
  }
  return best === undefined ? undefined : Number(best.relevance);
}
