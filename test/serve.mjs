// Static server for the fixtures, on a fixed port so a browser session can be pointed at a
// stable URL. Used for manual and CDP-driven verification, not by the automated suites.
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serveFiles } from '../tools/serve-files.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));
await serveFiles(join(HERE, 'fixtures'), { port: 8787, index: 'france-travail.html' });
console.log('fixtures on http://127.0.0.1:8787');
