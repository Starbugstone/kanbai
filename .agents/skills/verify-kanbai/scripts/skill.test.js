import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SKILL = fileURLToPath(new URL('..', import.meta.url));
const SEEDS = fileURLToPath(new URL('../../../../e2e/tests/seeds.ts', import.meta.url));

test('every e2e seed the skill names is exported by e2e/tests/seeds.ts', () => {
  const exported = new Set(
    [...readFileSync(SEEDS, 'utf8').matchAll(/^export const (\w+_SEED)\b/gm)].map((m) => m[1]),
  );
  const named = readdirSync(SKILL, { recursive: true })
    .filter((file) => /\.(md|js)$/.test(file) && !file.endsWith('.test.js'))
    .flatMap((file) => [...readFileSync(join(SKILL, file), 'utf8').matchAll(/e2e:(\w+_SEED)/g)])
    .map((match) => match[1]);
  assert.ok(named.length > 0);
  assert.deepEqual(
    named.filter((name) => !exported.has(name)),
    [],
  );
});
