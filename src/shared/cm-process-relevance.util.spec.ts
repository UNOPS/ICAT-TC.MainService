import {
  collectProcessRelevance,
  latestRelevance,
  NOT_RELEVANT,
} from './cm-process-relevance.util';

describe('collectProcessRelevance', () => {
  it('maps each process characteristic to its submitted relevance', () => {
    const map = collectProcessRelevance([
      { characteristic: { id: 10 }, relevance: 2 },
      { characteristic: { id: 10 }, relevance: 2 },
      { characteristic: { id: 11 }, relevance: 0 },
    ]);
    expect([...map]).toEqual([
      [10, 2],
      [11, 0],
    ]);
  });

  it('keeps Not relevant (0) instead of treating it as missing', () => {
    const map = collectProcessRelevance([
      { characteristic: { id: 5 }, relevance: 0 },
    ]);
    expect(map.get(5)).toBe(NOT_RELEVANT);
  });

  it('accepts numeric strings', () => {
    const map = collectProcessRelevance([
      { characteristic: { id: 5 }, relevance: '1' },
    ]);
    expect(map.get(5)).toBe(1);
  });

  it('ignores outcome rows, rows without a characteristic and rows without a relevance', () => {
    const map = collectProcessRelevance([
      { characteristic: { id: 1 }, selectedSdg: { id: 3 }, relevance: 0 },
      { characteristic: {}, relevance: 0 },
      { relevance: 0 },
      { characteristic: { id: 2 } },
      { characteristic: { id: 2 }, relevance: null },
      { characteristic: { id: 2 }, relevance: '' },
    ]);
    expect(map.size).toBe(0);
  });

  it('treats an empty SDG object as a process row', () => {
    const map = collectProcessRelevance([
      { characteristic: { id: 4 }, selectedSdg: {}, relevance: 0 },
    ]);
    expect(map.get(4)).toBe(0);
  });

  it('lets the last value win for a repeated characteristic', () => {
    const map = collectProcessRelevance([
      { characteristic: { id: 7 }, relevance: 2 },
      { characteristic: { id: 7 }, relevance: 0 },
    ]);
    expect(map.get(7)).toBe(0);
  });
});

describe('latestRelevance', () => {
  it('uses the most recently edited row', () => {
    expect(
      latestRelevance([
        { id: 1, relevance: 2, editedOn: '2026-10-01T10:00:00Z' },
        { id: 2, relevance: 0, editedOn: '2026-11-01T10:00:00Z' },
        { id: 3, relevance: 2, editedOn: '2026-09-01T10:00:00Z' },
      ]),
    ).toBe(0);
  });

  it('breaks editedOn ties by highest id', () => {
    const t = new Date('2026-11-01T10:00:00Z');
    expect(
      latestRelevance([
        { id: 9, relevance: 1, editedOn: t },
        { id: 4, relevance: 2, editedOn: t },
      ]),
    ).toBe(1);
  });

  it('prefers a dated row over one without editedOn', () => {
    expect(
      latestRelevance([
        { id: 99, relevance: 2, editedOn: null },
        { id: 1, relevance: 0, editedOn: '2026-01-01T00:00:00Z' },
      ]),
    ).toBe(0);
  });

  it('skips rows without a relevance and returns undefined if none has one', () => {
    expect(
      latestRelevance([
        { id: 2, relevance: null, editedOn: '2026-12-01T00:00:00Z' },
        { id: 1, relevance: 1, editedOn: '2026-01-01T00:00:00Z' },
      ]),
    ).toBe(1);
    expect(latestRelevance([{ id: 1, relevance: null }])).toBeUndefined();
    expect(latestRelevance([])).toBeUndefined();
  });

  it('returns 0 for Not relevant rather than a falsy fallthrough', () => {
    expect(latestRelevance([{ id: 1, relevance: '0' }])).toBe(0);
  });
});
