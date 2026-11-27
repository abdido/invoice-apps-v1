import express from 'express';
import { access } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createApp } from './app.mjs';
import { openDatabase } from './db.mjs';
import { processPdf } from './documents.mjs';

const dev = process.argv.includes('--dev');
const host = process.env.HOST || '127.0.0.1';
const port = Number(process.env.PORT || 4173);
const publicUrl = process.env.PUBLIC_ORIGIN ? new URL(process.env.PUBLIC_ORIGIN) : null;
if (publicUrl && (!['http:','https:'].includes(publicUrl.protocol) || publicUrl.username || publicUrl.password
  || publicUrl.pathname !== '/' || publicUrl.search || publicUrl.hash)) {
  throw new Error('PUBLIC_ORIGIN harus berupa origin HTTP atau HTTPS tanpa kredensial maupun path.');
}
if (dev && !['127.0.0.1','::1','localhost'].includes(host)) {
  throw new Error('Mode dev hanya untuk loopback. Gunakan pnpm build dan pnpm start untuk menguji lewat Wi-Fi.');
}
const publicOrigin = publicUrl?.origin ?? '';
const secure = process.env.COOKIE_SECURE === '1' || publicUrl?.protocol === 'https:';
const trustProxy = process.env.TRUST_PROXY === '1' ? 'loopback' : process.env.TRUST_PROXY;
if (!dev) await access(resolve('dist/index.html'));
const db = await openDatabase({ url:process.env.DATABASE_URL, path:process.env.DATA_DIR });
const app = createApp(db,{ secure,publicOrigin,trustProxy:trustProxy === '0' ? false : trustProxy });
let vite;
if (dev) {
  const { createServer } = await import('vite');
  vite = await createServer({ server:{ middlewareMode:true, hmr:false } });
  app.use(vite.middlewares);
} else {
  app.use((_req,res,next) => {
    res.set('Content-Security-Policy',"default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
    next();
  });
  app.use(express.static('dist'));
  app.get(/^\/i\/[\w-]+$/, (_req,res) => res.sendFile(resolve('dist/index.html')));
}
const server = app.listen(port,host,() => console.log('InvoiceKu · http://'+host+':'+port));
let working = false;
let job = Promise.resolve();
let nextSessionCleanup = 0;
async function work() {
  if (Date.now() >= nextSessionCleanup) {
    await db.query('DELETE FROM sessions WHERE expires_at <= now()');
    nextSessionCleanup = Date.now() + 600_000;
  }
  await processPdf(db);
}
const timer = setInterval(() => {
  if (working) return;
  working = true;
  job = work().catch((e) => console.error('Background worker:',e.code || e.name)).finally(() => { working = false; });
},700);
async function stop() {
  clearInterval(timer);
  await vite?.close();
  await new Promise((done) => server.close(done));
  await job;
  await db.close();
}
process.once('SIGINT',stop);
process.once('SIGTERM',stop);
