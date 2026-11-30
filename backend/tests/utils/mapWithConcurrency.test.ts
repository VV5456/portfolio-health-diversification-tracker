import { mapWithConcurrency } from '../../src/utils/mapWithConcurrency.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('mapWithConcurrency', () => {
  it('never runs more than `limit` calls at once', async () => {
    let inFlight = 0;
    let max = 0;
    await mapWithConcurrency(Array.from({ length: 20 }, (_, i) => i), 3, async () => {
      inFlight++;
      max = Math.max(max, inFlight);
      await sleep(2);
      inFlight--;
    });
    expect(max).toBe(3);
  });

  it('keeps results in input order even when calls finish out of order', async () => {
    const out = await mapWithConcurrency([30, 5, 15, 1], 4, async (ms, i) => {
      await sleep(ms);
      return `${i}:${ms}`;
    });
    expect(out).toEqual(['0:30', '1:5', '2:15', '3:1']);
  });

  it('handles an empty list and a limit larger than the list', async () => {
    expect(await mapWithConcurrency([], 5, async (x) => x)).toEqual([]);
    expect(await mapWithConcurrency([1, 2], 10, async (x) => x * 2)).toEqual([2, 4]);
  });

  it('rejects if a call rejects', async () => {
    await expect(
      mapWithConcurrency([1, 2, 3], 2, async (x) => {
        if (x === 2) throw new Error('boom');
        return x;
      })
    ).rejects.toThrow('boom');
  });

  it('rejects an invalid limit', async () => {
    await expect(mapWithConcurrency([1], 0, async (x) => x)).rejects.toThrow(RangeError);
  });
});
