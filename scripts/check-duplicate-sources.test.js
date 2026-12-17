import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { findDuplicateSources } from './check-duplicate-sources.js';

const RENDERER = 'export function render(text) {\n  return text.trim();\n}\n';
const SCRIPT = fileURLToPath(new URL('./check-duplicate-sources.js', import.meta.url));

function repo(t, files) {
  const root = mkdtempSync(join(tmpdir(), 'kanbai-duplicates-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

test('reports a source file copied into another package, wherever it sits there', async (t) => {
  const root = repo(t, {
    'packages/web/src/markdown/render.ts': RENDERER,
    'packages/poker-web/src/markdown.ts': RENDERER,
    'packages/poker-web/src/room.ts': 'export const room = 1;\n',
  });
  assert.deepEqual(await findDuplicateSources(root), [
    ['packages/poker-web/src/markdown.ts', 'packages/web/src/markdown/render.ts'],
  ]);
});

test('reads Vue components and dev entry points, and ignores line endings', async (t) => {
  const root = repo(t, {
    'packages/web/src/Card.vue': '<template>\n  <p />\n</template>\n',
    'packages/poker-web/src/Card.vue': '<template>\r\n  <p />\r\n</template>\r\n',
    'packages/server/dev/serve.ts': RENDERER,
    'packages/poker-server/dev/serve.ts': RENDERER,
  });
  assert.deepEqual(await findDuplicateSources(root), [
    ['packages/poker-server/dev/serve.ts', 'packages/server/dev/serve.ts'],
    ['packages/poker-web/src/Card.vue', 'packages/web/src/Card.vue'],
  ]);
});

test('accepts tests, declarations, build output, dependencies, copies inside one package and different files', async (t) => {
  const root = repo(t, {
    'packages/web/src/render.test.ts': RENDERER,
    'packages/poker-web/src/render.test.ts': RENDERER,
    'packages/web/src/env.d.ts': '/// <reference types="vite/client" />\n',
    'packages/poker-web/src/env.d.ts': '/// <reference types="vite/client" />\n',
    'packages/core/test/helpers.ts': RENDERER,
    'packages/forges/test/helpers.ts': RENDERER,
    'packages/cli/src/dist/render.js': RENDERER,
    'packages/server/src/node_modules/x/index.js': RENDERER,
    'packages/markdown/src/a.ts': RENDERER,
    'packages/markdown/src/b.ts': RENDERER,
    'packages/web/src/render.ts': `${RENDERER}// web\n`,
  });
  assert.deepEqual(await findDuplicateSources(root), []);
});

test('the repository has no copied source file', async () => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  assert.deepEqual(await findDuplicateSources(root), []);
});

test('the command exits 1 and names both copies, from the root above its own folder', (t) => {
  const root = repo(t, {
    'packages/web/src/markdown/render.ts': RENDERER,
    'packages/poker-web/src/markdown.ts': RENDERER,
  });
  mkdirSync(join(root, 'scripts'));
  copyFileSync(SCRIPT, join(root, 'scripts/check-duplicate-sources.js'));
  const run = spawnSync(process.execPath, [join(root, 'scripts/check-duplicate-sources.js')], {
    encoding: 'utf8',
  });
  assert.equal(run.status, 1);
  assert.match(
    run.stderr,
    /packages\/poker-web\/src\/markdown\.ts, packages\/web\/src\/markdown\/render\.ts/,
  );
});
