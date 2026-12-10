import { describe, expect, test, vi, beforeEach } from 'vitest';

const mockLogResult = vi.fn();

vi.mock('utils', () => ({
  logResult: mockLogResult,
}));

const importSubject = async () => {
  const { getFirstValidatorGIndex } =
    await import('../../utils/proof/first-validator-gindex.js');
  return getFirstValidatorGIndex;
};

const rowsFor = async (forks: string[]) => {
  const getFirstValidatorGIndex = await importSubject();
  getFirstValidatorGIndex(forks);
  return mockLogResult.mock.calls[0]?.[0]?.data as string[][];
};

// Validators field gindexes the Gloas verifiers hardcode, see CLGIndices.sol in
// lidofinance/core#2017 (VALIDATORS_PRE_GLOAS = 0x4b, VALIDATORS = 0x166)
const CAPELLA_VALIDATORS_GINDEX = '0x2b';
const ELECTRA_VALIDATORS_GINDEX = '0x4b';
const GLOAS_VALIDATORS_GINDEX = '0x166';

// First validator gindex packed with the list depth, the pre-Gloas verifier input
const CAPELLA_PACKED_GINDEX =
  '0x0000000000000000000000000000000000000000000000000056000000000028';
const ELECTRA_PACKED_GINDEX =
  '0x0000000000000000000000000000000000000000000000000096000000000028';

describe('getFirstValidatorGIndex', () => {
  beforeEach(() => {
    mockLogResult.mockClear();
  });

  test('returns the validators field gindex and the packed first validator before gloas', async () => {
    const rows = await rowsFor(['capella', 'deneb', 'electra', 'fulu']);

    expect(rows).toEqual([
      [
        'capella',
        CAPELLA_VALIDATORS_GINDEX,
        'VALIDATORS_PRE_GLOAS',
        CAPELLA_PACKED_GINDEX,
      ],
      [
        'deneb',
        CAPELLA_VALIDATORS_GINDEX,
        'VALIDATORS_PRE_GLOAS',
        CAPELLA_PACKED_GINDEX,
      ],
      [
        'electra',
        ELECTRA_VALIDATORS_GINDEX,
        'VALIDATORS_PRE_GLOAS',
        ELECTRA_PACKED_GINDEX,
      ],
      [
        'fulu',
        ELECTRA_VALIDATORS_GINDEX,
        'VALIDATORS_PRE_GLOAS',
        ELECTRA_PACKED_GINDEX,
      ],
    ]);
  });

  test('returns only the validators field gindex for gloas', async () => {
    const rows = await rowsFor(['gloas']);

    expect(rows[0]).toEqual([
      'gloas',
      GLOAS_VALIDATORS_GINDEX,
      'VALIDATORS',
      '-',
    ]);
  });

  test('rejects an unknown fork instead of emitting a gindex', async () => {
    const getFirstValidatorGIndex = await importSubject();

    expect(() => getFirstValidatorGIndex(['notafork'])).toThrow(
      'Fork name [notafork] is not supported',
    );
    expect(mockLogResult).not.toHaveBeenCalled();
  });
});
