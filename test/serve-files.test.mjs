// The test server must stay on this machine and inside its folder.
import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serveFiles } from '../tools/serve-files.mjs';

// `fetch` tidies "../" away before sending; a raw request does not.
const get = (port, path) =>
  new Promise((done, fail) => {
    request({ host: '127.0.0.1', port, path }, (res) => {
      let body = '';
      res.on('data', (d) => {
        body += d;
      });
      res.on('end', () => done({ status: res.statusCode, type: res.headers['content-type'], body }));
    })
      .on('error', fail)
      .end();
  });

test('the test server stays on this machine and inside its folder', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'epimoni-serve-'));
  for (const d of ['site', 'site-private', 'icons']) await mkdir(join(dir, d));
  await writeFile(join(dir, 'site', 'index.html'), 'home');
  await writeFile(join(dir, 'icons', 'a.png'), 'png');
  await writeFile(join(dir, 'secret.txt'), 'secret');
  await writeFile(join(dir, 'site-private', 'x.txt'), 'secret');
  await symlink(join(dir, 'secret.txt'), join(dir, 'site', 'link.txt'));
  const server = await serveFiles(join(dir, 'site'), { mounts: { icons: join(dir, 'icons') } });
  t.after(async () => {
    server.close();
    await rm(dir, { recursive: true, force: true });
  });
  const { port, address } = server.address();
  assert.equal(address, '127.0.0.1');

  assert.equal((await get(port, '/?x=1')).body, 'home');
  assert.deepEqual(await get(port, '/icons/a.png'), { status: 200, type: 'image/png', body: 'png' });

  for (const path of [
    '/../secret.txt',
    '/%2e%2e/secret.txt',
    '/..%2fsecret.txt',
    '/icons/../../secret.txt',
    '/../site-private/x.txt',
    '/link.txt',
    '/%zz',
    '/missing.html',
  ]) {
    const res = await get(port, path);
    assert.equal(res.status, 404, path);
    assert.ok(!res.body.includes('secret'), path);
  }
});
