import request from 'supertest';
import { useInMemoryMongo } from '../helpers/mongoMemory.js';
import { buildTestApp } from '../helpers/testApp.js';

describe('Targets API (/api/targets)', () => {
  useInMemoryMongo();

  let t: ReturnType<typeof buildTestApp>;
  beforeEach(() => {
    t = buildTestApp();
  });

  const categories = async () =>
    (await request(t.app).get('/api/targets')).body.targets.map((x: any) => `${x.category}:${x.targetPercent}`).sort();

  it('GET returns an empty list initially', async () => {
    const res = await request(t.app).get('/api/targets');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ targets: [] });
  });

  it('POST an array replaces the whole set, so removed categories stay removed (audit #5)', async () => {
    await request(t.app).post('/api/targets').send([
      { category: 'IT', targetPercent: 70 },
      { category: 'Banking', targetPercent: 30 }
    ]);
    const res = await request(t.app).post('/api/targets').send({ targets: [{ category: 'Energy', targetPercent: 40 }] });

    expect(res.status).toBe(200);
    expect(res.body.targets).toHaveLength(1);
    expect(await categories()).toEqual(['Energy:40']);
  });

  it('POST an empty array clears all targets', async () => {
    await request(t.app).post('/api/targets').send([{ category: 'IT', targetPercent: 50 }]);
    const res = await request(t.app).post('/api/targets').send([]);
    expect(res.status).toBe(200);
    expect(await categories()).toEqual([]);
  });

  it('POST a single object upserts one category and keeps the others', async () => {
    await request(t.app).post('/api/targets').send([
      { category: 'IT', targetPercent: 50 },
      { category: 'Banking', targetPercent: 20 }
    ]);
    const res = await request(t.app).post('/api/targets').send({ category: 'banking', targetPercent: 30 });
    expect(res.status).toBe(200);
    expect(res.body.target).toMatchObject({ category: 'Banking', targetPercent: 30 });
    expect(await categories()).toEqual(['Banking:30', 'IT:50']);
  });

  it('POST normalizes category names to the canonical sector', async () => {
    await request(t.app).post('/api/targets').send([{ category: 'it', targetPercent: 60 }]);
    expect(await categories()).toEqual(['IT:60']);
  });

  it('POST an array totalling over 100% -> 400 TARGETS_EXCEED_100 and nothing changes (audit #4)', async () => {
    await request(t.app).post('/api/targets').send([{ category: 'IT', targetPercent: 50 }]);
    const res = await request(t.app).post('/api/targets').send([
      { category: 'IT', targetPercent: 70 },
      { category: 'Banking', targetPercent: 40 }
    ]);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('TARGETS_EXCEED_100');
    expect(res.body.error.message).toContain('110%');
    expect(await categories()).toEqual(['IT:50']);
  });

  it('POST a single target that pushes the stored total over 100% -> 400', async () => {
    await request(t.app).post('/api/targets').send([
      { category: 'IT', targetPercent: 60 },
      { category: 'Banking', targetPercent: 30 }
    ]);
    const res = await request(t.app).post('/api/targets').send({ category: 'Energy', targetPercent: 20 });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('TARGETS_EXCEED_100');
  });

  it('POST exactly 100% (with float noise) is accepted', async () => {
    const res = await request(t.app).post('/api/targets').send([
      { category: 'IT', targetPercent: 33.33 },
      { category: 'Banking', targetPercent: 33.33 },
      { category: 'Energy', targetPercent: 33.34 }
    ]);
    expect(res.status).toBe(200);
  });

  it('POST duplicate categories in one request -> 400', async () => {
    const res = await request(t.app).post('/api/targets').send([
      { category: 'IT', targetPercent: 10 },
      { category: 'it', targetPercent: 20 }
    ]);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_INPUT');
    expect(res.body.error.details[0].issue).toContain('Duplicate category');
  });

  it.each([
    [{ category: '', targetPercent: 10 }],
    [{ category: 'IT', targetPercent: -1 }],
    [{ category: 'IT', targetPercent: 101 }],
    [{ category: 'IT', targetPercent: 'ten' }]
  ])('POST %j -> 400 INVALID_INPUT', async (body) => {
    const res = await request(t.app).post('/api/targets').send(body);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_INPUT');
  });
});
