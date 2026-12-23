// SPDX-License-Identifier: Apache-2.0
// The one static server behind the test suites, the screenshots and the playground.
//
// It listens on 127.0.0.1 only and never reads outside the folder it was given. Without a host,
// `listen` binds every interface, and Node leaves `../` in `req.url` as the client sent it, so
// anyone on the same network could read the developer's files while a suite ran.

import { createServer } from 'node:http';
import { readFile, realpath } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
};

/**
 * Serve `root`, and any `mounts` ({ prefix: folder }) in place of it for paths under that prefix.
 * `index` is the file served for a path that ends in "/".
 */
export async function serveFiles(root, { port = 0, index = 'index.html', mounts = {} } = {}) {
  const server = createServer(async (req, res) => {
    try {
      let path = decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '');
      if (!path || path.endsWith('/')) path += index;
      const mount = Object.keys(mounts).find((prefix) => path.startsWith(`${prefix}/`));
      const base = await realpath(mount ? mounts[mount] : root);
      const asked = resolve(base, mount ? path.slice(mount.length + 1) : path);
      if (!asked.startsWith(base + sep)) throw new Error('outside the served folder');
      // Checked again with links followed, so a link cannot lead out either.
      const file = await realpath(asked);
      if (!file.startsWith(base + sep)) throw new Error('outside the served folder');
      const body = await readFile(file);
      res.writeHead(200, { 'content-type': MIME[extname(file)] || 'text/plain' });
      res.end(body);
    } catch {
      res.writeHead(404);
      res.end('not found');
    }
  });
  await new Promise((done, fail) => {
    server.once('error', fail);
    server.listen(port, '127.0.0.1', done);
  });
  return server;
}
