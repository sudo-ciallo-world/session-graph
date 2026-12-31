import { createServer } from 'node:net';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';

// Opening the store appends to the journal, long before the HTTP port is taken. A second service started
// during a slow restart used to append the same rows again. Windows drops the pipe when the process ends,
// however it ends, so there is no stale lock to clean up and nothing to poll while idle.
export async function claimWriter(database, { waitMs = 30_000 } = {}) {
  const pipe = '\\\\.\\pipe\\sg-core-' + createHash('sha256').update(resolve(database).toLowerCase()).digest('hex').slice(0, 32);
  for (const until = Date.now() + waitMs; ;) {
    const lock = createServer(socket => socket.destroy());
    try {
      await new Promise((done, fail) => { lock.once('error', fail); lock.listen(pipe, done); });
      return lock.unref();
    } catch (error) {
      if (error.code !== 'EADDRINUSE') throw error;
      if (Date.now() >= until) throw Object.assign(new Error('Another sg-core already owns this database'), { code: 'SG_WRITER_BUSY' });
      await new Promise(done => setTimeout(done, 250));
    }
  }
}
