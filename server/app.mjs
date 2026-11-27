import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { MAX_RUPIAH } from '../shared/money.mjs';
import { one, rows } from './db.mjs';
import * as invoices from './invoices.mjs';
import { receiptPdf } from './documents.mjs';
import { checkPassword, email, hash, id, integer, passwordHash, requireValue, string, today, token, uuid } from './validation.mjs';

function requestLimiter(limit, options = {}) {
  return rateLimit({
    windowMs: 60_000,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'Terlalu banyak percobaan. Coba lagi dalam satu menit.' },
    ...options
  });
}

const SESSION_MS = 7 * 86_400_000;
async function createSession(db, userId) {
  const secret = token();
  await db.query('INSERT INTO sessions (token_hash,user_id,expires_at) VALUES ($1,$2,$3)',
    [hash(secret),userId,new Date(Date.now()+SESSION_MS)]);
  return secret;
}

async function once(db, req, scope, action) {
  const key = req.get('Idempotency-Key');
  requireValue(key && /^[a-zA-Z0-9_-]{16,120}$/.test(key), 'Identitas permintaan diperlukan.');
  const digest = hash(JSON.stringify(req.body));
  return db.transaction(async (tx) => {
    const params = [req.user.business_id, scope, key];
    await tx.query(`INSERT INTO operations (business_id,scope,request_key,request_hash)
      VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`, [...params,digest]);
    const previous = await one(tx, `SELECT request_hash,response FROM operations
      WHERE business_id=$1 AND scope=$2 AND request_key=$3 FOR UPDATE`,params);
    requireValue(previous.request_hash === digest,'Permintaan ulang berisi perubahan. Muat ulang sebelum mencoba lagi.',409);
    if (previous.response) return previous.response;
    const result = await action(tx);
    await tx.query('UPDATE operations SET response=$4 WHERE business_id=$1 AND scope=$2 AND request_key=$3',
      [...params,JSON.stringify(result)]);
    return result;
  });
}

export function createApp(db, { secure = false, publicOrigin = '', trustProxy = false } = {}) {
  const app = express();
  app.disable('x-powered-by');
  if (trustProxy) app.set('trust proxy', trustProxy === true ? 'loopback' : trustProxy);
  app.use((req,res,next) => {
    res.set('Referrer-Policy','no-referrer').set('X-Content-Type-Options','nosniff').set('X-Frame-Options','DENY');
    if (secure && !req.secure) return res.status(403).json({ error:'Gunakan HTTPS untuk mengakses InvoiceKu.' });
    if (req.secure) res.set('Strict-Transport-Security','max-age=31536000');
    if (req.path.startsWith('/i/')) res.set('Cache-Control','no-store').set('X-Robots-Tag','noindex, nofollow');
    next();
  });
  const api = express.Router();
  app.use('/api', api);
  const mutation = (req) => ['POST','PATCH','PUT','DELETE'].includes(req.method);
  api.use((req,res,next) => {
    res.set('Cache-Control','no-store');
    if (mutation(req)) {
      const origin = req.get('Origin');
      const allowedOrigin = publicOrigin || req.protocol + '://' + req.get('Host');
      requireValue(!origin || origin === allowedOrigin, 'Asal permintaan tidak diizinkan.',403);
      requireValue(req.is('application/json'), 'Gunakan data JSON.', 415);
    }
    next();
  });
  api.use('/auth', requestLimiter(20));
  api.use('/public', requestLimiter(120));
  api.use(express.json({ limit:'150kb', strict:true }));
  api.use((req,_res,next) => {
    if (mutation(req)) {
      requireValue(req.body && typeof req.body === 'object' && !Array.isArray(req.body),'Data JSON harus berupa objek.');
    }
    next();
  });
  api.get('/health', (_req,res) => res.json({ status:'ok' }));
  const auth = express.Router();
  api.use('/auth', auth);
  const cookie = (req) => ({ httpOnly:true, secure:secure || req.secure, sameSite:'lax', path:'/' });
  const accountLimit = requestLimiter(8, {
    skipSuccessfulRequests: true,
    keyGenerator: (req) => hash(email(req.body.email,true))
  });

  function login(req, res, secret, recoveryCode) {
    if (req.get('X-InvoiceKu-Client') === 'android') return res.json({ token:secret,recoveryCode });
    res.cookie('invoiceku_session',secret,{ ...cookie(req),maxAge:SESSION_MS }).json({ signedIn:true,recoveryCode });
  }
  function credentials(body, isNew) {
    const address = email(body.email,true);
    const password = body.password;
    requireValue(typeof password === 'string' && password.length >= (isNew ? 10 : 1) && password.length <= 128,
      'Gunakan kata sandi 10–128 karakter.');
    return { address,password };
  }
  auth.post('/register', async (req,res) => {
    const { address,password } = credentials(req.body,true);
    const businessName = string(req.body.name,'nama usaha',120,true);
    const passwordDigest = await passwordHash(password);
    const recoveryCode = token();
    const businessId = id();
    const userId = id();
    let session;
    try {
      session = await db.transaction(async (tx) => {
        await tx.query('INSERT INTO businesses (id,name,email) VALUES ($1,$2,$3)',[businessId,businessName,address]);
        await tx.query('INSERT INTO users (id,business_id,email,password,recovery_hash) VALUES ($1,$2,$3,$4,$5)',
          [userId,businessId,address,passwordDigest,hash(recoveryCode)]);
        return createSession(tx,userId);
      });
    } catch (e) {
      if (e.code === '23505') return res.status(409).json({ error:'Email sudah digunakan.' });
      throw e;
    }
    login(req,res,session,recoveryCode);
  });
  auth.post('/login', accountLimit, async (req,res) => {
    const { address,password } = credentials(req.body,false);
    const user = await one(db,'SELECT id,password FROM users WHERE email=$1',[address]);
    requireValue(await checkPassword(password,user?.password),'Email atau kata sandi salah.',401);
    const session = await db.transaction(async (tx) => {
      const current = await one(tx,'SELECT password FROM users WHERE id=$1 FOR UPDATE',[user.id]);
      requireValue(current?.password === user.password,'Email atau kata sandi salah.',401);
      return createSession(tx,user.id);
    });
    login(req,res,session);
  });
  auth.post('/recover', accountLimit, async (req,res) => {
    const { address,password } = credentials(req.body,true);
    const recovery = string(req.body.code,'kode pemulihan',64,true);
    const replacement = token();
    const passwordDigest = await passwordHash(password);
    const session = await db.transaction(async (tx) => {
      const updated = await one(tx,'UPDATE users SET password=$3,recovery_hash=$4 WHERE email=$1 AND recovery_hash=$2 RETURNING id',
        [address,hash(recovery),passwordDigest,hash(replacement)]);
      requireValue(updated,'Email atau kode pemulihan salah.',401);
      await tx.query('DELETE FROM sessions WHERE user_id=$1',[updated.id]);
      return createSession(tx,updated.id);
    });
    login(req,res,session,replacement);
  });

  function pdf(req,res,content,filename) {
    requireValue(content,'PDF sedang disiapkan. Coba lagi sebentar.',409);
    if (req.query.format === 'base64') return res.json({ name:filename, data:Buffer.from(content).toString('base64') });
    return res.type('application/pdf').attachment(filename).send(Buffer.from(content));
  }
  api.get('/public/:token', async (req,res) => res.json(await invoices.portal(db,req.params.token)));
  api.get('/public/:token/pdf', async (req,res) => {
    const invoice = await invoices.portal(db,req.params.token);
    const file = await one(db,'SELECT content FROM invoice_files WHERE invoice_id=$1',[invoice.id]);
    pdf(req,res,file?.content,invoice.number.replaceAll('/','-')+'.pdf');
  });

  api.use(async (req,_res,next) => {
    const header = req.get('Authorization');
    const stored = req.get('Cookie')?.match(/(?:^|;\s*)invoiceku_session=([\w-]+)/)?.[1];
    const secret = header?.startsWith('Bearer ') ? header.slice(7) : stored;
    requireValue(secret && /^[\w-]{43}$/.test(secret),'Masuk untuk melanjutkan.',401);
    req.session = hash(secret);
    req.user = await one(db,`SELECT u.id,u.business_id,u.email FROM sessions s JOIN users u ON u.id=s.user_id
      WHERE s.token_hash=$1 AND s.expires_at>now()`,[req.session]);
    requireValue(req.user,'Sesi berakhir. Masuk kembali.',401);
    next();
  });
  api.post('/logout', async (req,res) => {
    await db.query('DELETE FROM sessions WHERE token_hash=$1',[req.session]);
    res.clearCookie('invoiceku_session',cookie(req)).json({ signedIn:false });
  });
  api.get('/me', async (req,res) => {
    const profile = await invoices.business(db,req.user);
    res.json({ email:req.user.email, profile, today:today(profile.timezone), publicOrigin });
  });
  api.put('/profile', async (req,res) => {
    const b = req.body;
    const zone = string(b.timezone,'zona waktu',80,true);
    try { today(zone); } catch { requireValue(false,'Zona waktu tidak valid.'); }
    const prefix = string(b.prefix,'prefiks nomor',10,true).toUpperCase();
    requireValue(/^[A-Z0-9-]+$/.test(prefix),'Prefiks hanya dapat berisi huruf, angka, dan tanda hubung.');
    const profile = await db.transaction(async (tx) => {
      const updated = await one(tx,`UPDATE businesses SET name=$2,address=$3,email=$4,bank=$5,timezone=$6,prefix=$7,terms=$8
        WHERE id=$1 RETURNING *`,[req.user.business_id,string(b.name,'nama usaha',120,true),
        string(b.address,'alamat',500),email(b.email),string(b.bank,'instruksi rekening',500),zone,prefix,
        integer(b.terms,'tempo',0,365)]);
      await invoices.audit(tx,req.user,updated.id,'business.updated');
      return updated;
    });
    res.json({ profile,today:today(profile.timezone) });
  });

  const master = [
    { route:'customers', validate:(b) => [string(b.name,'nama pelanggan',120,true),email(b.email),
      string(b.phone,'telepon',40),string(b.address,'alamat',500)], columns:['name','email','phone','address'] },
    { route:'catalog', validate:(b) => [string(b.name,'nama item',120,true),string(b.unit,'satuan',25),
      integer(b.price,'harga',0,MAX_RUPIAH)], columns:['name','unit','price'] }
  ];
  for (const { route, validate, columns } of master) {
    api.get('/'+route, async (req,res) => res.json(await rows(db,'SELECT * FROM '+route+' WHERE business_id=$1 ORDER BY archived,name',[req.user.business_id])));
    api.post('/'+route, async (req,res) => {
      const placeholders = columns.map((_,index) => '$'+(index+3)).join(',');
      const saved = await once(db,req,route,(tx) => one(tx,`INSERT INTO ${route} (id,business_id,${columns.join(',')})
        VALUES ($1,$2,${placeholders}) RETURNING *`,[id(),req.user.business_id,...validate(req.body)]));
      res.json(saved);
    });
    api.put('/'+route+'/:id', async (req,res) => {
      requireValue(typeof req.body.archived === 'boolean','Status arsip tidak valid.');
      const updates = columns.map((column,index) => column+'=$'+(index+4)).join(',');
      const saved = await one(db,`UPDATE ${route} SET archived=$3,${updates} WHERE id=$1 AND business_id=$2 RETURNING *`,
        [uuid(req.params.id),req.user.business_id,req.body.archived,...validate(req.body)]);
      requireValue(saved,'Data tidak ditemukan.',404);
      res.json(saved);
    });
  }

  api.get('/invoices', async (req,res) => res.json(await invoices.listInvoices(db,req.user)));
  api.get('/invoices/:id', async (req,res) => res.json(await invoices.invoiceDetail(db,req.user,req.params.id)));
  api.post('/invoices', async (req,res) => res.json(await once(db,req,'invoice.create',(tx) => invoices.saveDraft(tx,req.user,req.body))));
  api.patch('/invoices/:id', async (req,res) => res.json(await once(db,req,'invoice.edit:'+uuid(req.params.id),
    (tx) => invoices.saveDraft(tx,req.user,req.body,req.params.id))));
  for (const [route, action] of Object.entries({
    issue:invoices.issue, void:invoices.voidInvoice, payments:invoices.receive,
    'revoke-links':(tx,user,_input,invoiceId) => invoices.revoke(tx,user,invoiceId)
  })) {
    api.post('/invoices/:id/'+route, async (req,res) => res.json(await once(db,req,route+':'+uuid(req.params.id),
      (tx) => action(tx,req.user,req.body,req.params.id))));
  }
  api.post('/invoices/:id/links', async (req,res) => {
    res.json(await db.transaction((tx) => invoices.share(tx,req.user,req.params.id)));
  });
  for (const [route, action] of Object.entries({ refunds:invoices.refund, reversals:invoices.reverse })) {
    api.post('/payments/:id/'+route, async (req,res) => res.json(await once(db,req,route+':'+uuid(req.params.id),
      (tx) => action(tx,req.user,req.body,req.params.id))));
  }
  api.get('/invoices/:id/pdf', async (req,res) => {
    const data = await one(db,`SELECT f.content,i.number FROM invoice_files f JOIN invoices i ON i.id=f.invoice_id
      WHERE i.business_id=$1 AND i.id=$2 AND i.status='issued'`,[req.user.business_id,uuid(req.params.id)]);
    requireValue(data,'PDF tidak tersedia.',404);
    pdf(req,res,data.content,data.number.replaceAll('/','-')+'.pdf');
  });
  api.post('/invoices/:id/retry-pdf', async (req,res) => {
    const file = await one(db,`UPDATE invoice_files f SET attempts=0,retry_at=now(),last_error=NULL
      FROM invoices i WHERE f.invoice_id=i.id AND i.business_id=$1 AND i.id=$2 AND i.status='issued'
        AND f.content IS NULL AND f.attempts>=4 RETURNING f.invoice_id`,[req.user.business_id,uuid(req.params.id)]);
    requireValue(file,'PDF sudah tersedia atau masih diproses.',409);
    res.json({ queued:true });
  });
  api.get('/payments/:id/receipt', async (req,res) => {
    const p = await one(db,'SELECT *,received_on::text AS received FROM payments WHERE id=$1 AND business_id=$2',
      [uuid(req.params.id),req.user.business_id]);
    requireValue(p,'Kuitansi tidak ditemukan.',404);
    const invoice = await invoices.invoiceDetail(db,req.user,p.invoice_id);
    pdf(req,res,await receiptPdf(invoice,p),'Kuitansi-'+p.id.slice(0,8)+'.pdf');
  });

  api.use((_req,res) => res.status(404).json({ error:'Rute tidak ditemukan.' }));
  api.use((error,_req,res,_next) => {
    if (error.status >= 400 && error.status < 500) {
      const message = error.type === 'entity.parse.failed' ? 'Data JSON tidak valid.' : error.message;
      return res.status(error.status).json({ error:message });
    }
    console.error('API error:',error.code || error.message);
    res.status(500).json({ error:'Terjadi gangguan. Coba kembali.' });
  });
  return app;
}
