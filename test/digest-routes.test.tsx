import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import type { Night } from '../src/digest/types.js';

const NORMAL = '2026-10-28';
const EMPTY = '2026-10-29';
const BAD = '2026-10-30';
const MISSING = '1999-01-01';

const normalLines = [
  '{"at":"2026-10-28T01:00:00+01:00","job":"lane/sync","status":"ok","owner":"ops","error":null}',
  '{"at":"2026-10-28T01:05:00+01:00","job":"notes/backup","status":"fail","owner":"ops","error":"quota exceeded"}',
  '{"at":"2026-10-28T01:10:00+01:00","job":"digest/render","status":"retry","owner":null,"error":"timeout"}',
  '{"at":"2026-10-28T01:11:00+01:00","job":"digest/render","status":"ok","owner":null,"error":null}',
  '{"at":"2026-10-28T01:20:00+01:00","job":"fixtures/refresh","status":"ok","owner":"lane","error":null}',
];

const config = { adapter: 'shim', installed: '2026-10-29T14:06:00+01:00', beatEverySeconds: 60, runsDir: '' };

let runsDir = '';
let app: ReturnType<typeof createApp>;

function pageJobs(html: string): string[] {
  return [...html.matchAll(/<tr[^>]*>\s*<td>([^<]+)<\/td>/g)].map((m) => m[1]!);
}

beforeAll(() => {
  runsDir = mkdtempSync(join(tmpdir(), 'rig-routes-'));
  writeFileSync(join(runsDir, `${NORMAL}.jsonl`), normalLines.join('\n') + '\n');
  writeFileSync(join(runsDir, `${EMPTY}.jsonl`), '');
  writeFileSync(join(runsDir, `${BAD}.jsonl`), [normalLines[0], 'not json', normalLines[4]].join('\n') + '\n');
  app = createApp({ ...config, runsDir });
});

afterAll(() => {
  rmSync(runsDir, { recursive: true, force: true });
});

describe('GET /digest/:night', () => {
  it('answers 200 with the jobs for a normal night', async () => {
    const res = await app.request(`/digest/${NORMAL}`);
    const html = await res.text();
    expect(res.status).toBe(200);
    expect(html).toContain(`digest ${NORMAL}`);
    expect(html).toContain('quota exceeded');
  });

  it('answers 404 for a night with no file', async () => {
    const res = await app.request(`/digest/${MISSING}`);
    expect(res.status).toBe(404);
    expect(await res.text()).toContain(`no digest for ${MISSING}`);
  });

  it('answers 404 for a night that is not a date', async () => {
    const res = await app.request('/digest/not-a-night');
    expect(res.status).toBe(404);
  });

  it('says "nothing ran" for an empty night file', async () => {
    const res = await app.request(`/digest/${EMPTY}`);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('nothing ran');
  });

  it('stays 200 and shows the bad-line count for a night with a bad line', async () => {
    const res = await app.request(`/digest/${BAD}`);
    const html = await res.text();
    expect(res.status).toBe(200);
    expect(html).toContain('1 bad lines skipped');
    expect(pageJobs(html)).toEqual(['fixtures/refresh', 'lane/sync']);
  });
});

describe('GET /api/digest/:night', () => {
  it('answers 200 with rows for a normal night', async () => {
    const res = await app.request(`/api/digest/${NORMAL}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Night;
    expect(body.night).toBe(NORMAL);
    expect(body.badLines).toBe(0);
    expect(body.rows.find((r) => r.job === 'digest/render')).toMatchObject({ runs: 2, retries: 1, lastStatus: 'ok' });
  });

  it('answers 404 for a night with no file', async () => {
    const res = await app.request(`/api/digest/${MISSING}`);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: `no digest for ${MISSING}` });
  });

  it('answers 200 with empty rows for an empty night', async () => {
    const res = await app.request(`/api/digest/${EMPTY}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ night: EMPTY, rows: [], badLines: 0 });
  });

  it('answers 200 and counts the bad line for a night with a bad line', async () => {
    const res = await app.request(`/api/digest/${BAD}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Night;
    expect(body.badLines).toBe(1);
    expect(body.rows.map((r) => r.job)).toEqual(['fixtures/refresh', 'lane/sync']);
  });
});

describe('page and JSON agree', () => {
  it.each([NORMAL, BAD])('list the same jobs in the same order for %s', async (night) => {
    const html = await (await app.request(`/digest/${night}`)).text();
    const body = (await (await app.request(`/api/digest/${night}`)).json()) as Night;
    expect(pageJobs(html)).toEqual(body.rows.map((r) => r.job));
  });

  it('lists the normal night jobs sorted by name', async () => {
    const html = await (await app.request(`/digest/${NORMAL}`)).text();
    expect(pageJobs(html)).toEqual(['digest/render', 'fixtures/refresh', 'lane/sync', 'notes/backup']);
  });
});
