import { calculate, MAX_RUPIAH } from '../shared/money.mjs';
import { one, rows } from './db.mjs';
import { date, hash, id, integer, requireValue, string, today, token, uuid } from './validation.mjs';

export async function audit(db, user, entity, event) {
  await db.query('INSERT INTO audit (id,business_id,actor_id,entity_id,event) VALUES ($1,$2,$3,$4,$5)',
    [id(), user.business_id, user.id, entity, event]);
}

export async function business(db, user, lock = false) {
  return one(db, 'SELECT * FROM businesses WHERE id=$1' + (lock ? ' FOR SHARE' : ''), [user.business_id]);
}

function normalize(record, timezone) {
  const total = Number(record.total);
  const paid = Number(record.paid ?? 0);
  const balance = record.status === 'issued' ? total - paid : 0;
  const paymentStatus = record.status === 'issued' ? (balance === 0 ? 'paid' : paid ? 'partial' : 'unpaid') : null;
  return { ...record, total, paid, balance, paymentStatus, overdue: balance > 0 && record.due < today(timezone) };
}

const stats = `SELECT i.*, i.due_date::text AS due, i.issue_date::text AS issued,
  COALESCE(i.snapshot->'customer'->>'name',c.name) AS customer_name,
  f.attempts AS pdf_attempts, (f.content IS NOT NULL) AS pdf_ready,
  COALESCE((SELECT SUM(p.allocated) FROM payments p
    WHERE p.invoice_id=i.id AND p.reversed_at IS NULL),0)::text AS paid
  FROM invoices i JOIN customers c ON c.id=i.customer_id
  LEFT JOIN invoice_files f ON f.invoice_id=i.id`;

async function existing(db, user, invoiceId, lock = false) {
  const invoice = await one(db, `SELECT *, due_date::text AS due, issue_date::text AS issued
    FROM invoices WHERE business_id=$1 AND id=$2` + (lock ? ' FOR UPDATE' : ''), [user.business_id, uuid(invoiceId)]);
  requireValue(invoice, 'Invoice tidak ditemukan.', 404);
  return invoice;
}

export async function listInvoices(db, user) {
  const profile = await business(db, user);
  const records = await rows(db, stats + ' WHERE i.business_id=$1 ORDER BY i.created_at DESC', [user.business_id]);
  return { today: today(profile.timezone), invoices: records.map(({ lines, snapshot, notes, ...record }) => normalize(record, profile.timezone)) };
}

export async function invoiceDetail(db, user, invoiceId) {
  return db.transaction(async (tx) => {
    const locked = await one(tx, 'SELECT id FROM invoices WHERE business_id=$1 AND id=$2 FOR SHARE',
      [user.business_id, uuid(invoiceId)]);
    requireValue(locked, 'Invoice tidak ditemukan.', 404);
    return lockedDetail(tx, user, invoiceId);
  });
}

async function lockedDetail(db, user, invoiceId) {
  const profile = await business(db, user);
  const invoice = await one(db, stats + ' WHERE i.business_id=$1 AND i.id=$2', [user.business_id, invoiceId]);
  const payments = await rows(db, `SELECT p.*,p.received_on::text AS received,
    COALESCE((SELECT SUM(r.amount) FROM refunds r WHERE r.payment_id=p.id),0)::text AS refunded
    FROM payments p WHERE business_id=$1 AND invoice_id=$2 ORDER BY received_on,created_at`, [user.business_id, invoiceId]);
  const refunds = await rows(db, `SELECT r.*,r.refunded_on::text AS refunded
    FROM refunds r JOIN payments p ON p.id=r.payment_id WHERE p.business_id=$1 AND p.invoice_id=$2
    ORDER BY r.refunded_on,r.created_at`, [user.business_id, invoiceId]);
  return { ...normalize(invoice, profile.timezone), today: today(profile.timezone), refunds,
    payments: payments.map((p) => ({
      ...p, amount: Number(p.amount), allocated: Number(p.allocated),
      available: p.reversed_at ? 0 : Number(p.amount) - Number(p.allocated) - Number(p.refunded)
    })) };
}

async function editValues(db, user, input, original) {
  const customerId = uuid(input.customerId);
  const customer = await one(db, 'SELECT * FROM customers WHERE business_id=$1 AND id=$2',
    [user.business_id, customerId]);
  requireValue(customer && (!customer.archived || original?.customer_id === customerId), 'Pilih pelanggan yang aktif.');
  let amounts;
  try { amounts = calculate(input.lines); } catch (error) { requireValue(false, error.message); }
  return [customerId, date(input.due, 'jatuh tempo'), JSON.stringify(amounts.lines),
    string(input.notes, 'catatan', 1800), amounts.total];
}

export async function saveDraft(db, user, input, invoiceId) {
  const original = invoiceId ? await existing(db, user, invoiceId, true) : null;
  requireValue(!original || original.status === 'draft', 'Invoice ini sudah terbit atau dibatalkan.', 409);
  const values = await editValues(db, user, input, original);
  if (original) {
    requireValue(original.version === integer(input.version, 'versi', 1, 2_147_483_647),
      'Draf telah berubah di perangkat lain. Muat ulang sebelum menyimpan lagi.', 409);
    await db.query(`UPDATE invoices SET customer_id=$3,due_date=$4,lines=$5,notes=$6,total=$7,version=version+1
      WHERE business_id=$1 AND id=$2`, [user.business_id, invoiceId, ...values]);
    return { id: invoiceId, version: original.version + 1 };
  }
  invoiceId = id();
  const replacement = input.replacementOf ? await existing(db, user, input.replacementOf, true) : null;
  requireValue(!replacement || replacement.status === 'void', 'Pilih invoice batal sebagai invoice asal.');
  await db.query(`INSERT INTO invoices (business_id,id,customer_id,due_date,lines,notes,total,replacement_of)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [user.business_id, invoiceId, ...values, replacement?.id ?? null]);
  return { id: invoiceId, version: 1 };
}

export async function issue(db, user, input, invoiceId) {
  const i = await existing(db, user, invoiceId, true);
  if (i.status === 'issued') return { id: i.id, number: i.number };
  requireValue(i.status === 'draft', 'Invoice ini sudah dibatalkan.', 409);
  requireValue(i.version === integer(input.version, 'versi', 1, 2_147_483_647),
    'Draf berubah. Buka kembali pratinjau.', 409);
  const profile = await business(db, user, true);
  const { name, email, address, bank } = profile;
  const issuedOn = today(profile.timezone);
  requireValue(i.due >= issuedOn && Number(i.total) > 0, 'Total harus positif dan jatuh tempo pada atau setelah tanggal terbit.');
  const customer = await one(db, 'SELECT name,email,address,phone FROM customers WHERE business_id=$1 AND id=$2',
    [user.business_id, i.customer_id]);
  const year = Number(issuedOn.slice(0,4));
  const series = await one(db, `INSERT INTO invoice_series (business_id,prefix,year,last_number) VALUES ($1,$2,$3,1)
    ON CONFLICT (business_id,prefix,year) DO UPDATE SET last_number=invoice_series.last_number+1 RETURNING last_number`,
  [user.business_id, profile.prefix, year]);
  const number = [profile.prefix, year, String(series.last_number).padStart(4, '0')].join('/');
  const snapshot = { seller: { name, email, address, bank }, customer, template: 1 };
  await db.query(`UPDATE invoices SET status='issued',number=$3,issue_date=$4,snapshot=$5,version=version+1
    WHERE business_id=$1 AND id=$2`, [user.business_id, i.id, number, issuedOn, JSON.stringify(snapshot)]);
  await db.query('INSERT INTO invoice_files (invoice_id) VALUES ($1)', [i.id]);
  await audit(db, user, i.id, 'invoice.issued');
  return { id: i.id, number };
}

export async function voidInvoice(db, user, input, invoiceId) {
  const i = await existing(db, user, invoiceId, true);
  requireValue(i.status === 'issued', 'Hanya invoice terbit yang dapat dibatalkan.', 409);
  const active = await one(db, 'SELECT 1 FROM payments WHERE invoice_id=$1 AND reversed_at IS NULL LIMIT 1', [i.id]);
  requireValue(!active, 'Selesaikan transaksi aktif sebelum membatalkan invoice.', 409);
  const reason = string(input.reason, 'alasan pembatalan', 300, true);
  await db.query("UPDATE invoices SET status='void',void_reason=$2,version=version+1 WHERE id=$1", [i.id, reason]);
  await db.query('UPDATE invoice_links SET revoked_at=now() WHERE invoice_id=$1 AND revoked_at IS NULL', [i.id]);
  await audit(db, user, i.id, 'invoice.voided');
  return { id: i.id };
}

async function moneyDate(db, user, input, minimum) {
  const profile = await business(db, user);
  const day = date(input.date,'tanggal transaksi');
  requireValue(day >= minimum && day <= today(profile.timezone), 'Tanggal transaksi berada di luar rentang yang diizinkan.');
  return day;
}

export async function receive(db, user, input, invoiceId) {
  const i = await existing(db, user, invoiceId, true);
  requireValue(i.status === 'issued', 'Pembayaran hanya untuk invoice terbit.', 409);
  const day = await moneyDate(db, user, input, i.issued);
  const amount = integer(input.amount, 'pembayaran', 1, MAX_RUPIAH);
  const method = string(input.method, 'metode', 40, true);
  const reference = string(input.reference, 'referensi', 120);
  const { paid } = await one(db, 'SELECT COALESCE(SUM(allocated),0)::text AS paid FROM payments WHERE invoice_id=$1 AND reversed_at IS NULL', [i.id]);
  const balance = Number(i.total) - Number(paid);
  const allocated = Math.min(amount, balance);
  const paymentId = id();
  await db.query(`INSERT INTO payments (id,business_id,invoice_id,amount,allocated,received_on,method,reference)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [paymentId,user.business_id,i.id,amount,allocated,day,method,reference]);
  await audit(db, user, paymentId, 'payment.received');
  return { id: paymentId, allocated, available: amount - allocated, balance: balance - allocated };
}

async function payment(db, user, paymentId) {
  const p = await one(db, 'SELECT *,received_on::text AS received FROM payments WHERE business_id=$1 AND id=$2',
    [user.business_id, uuid(paymentId)]);
  requireValue(p, 'Pembayaran tidak ditemukan.', 404);
  await existing(db, user, p.invoice_id, true);
  return one(db, 'SELECT *,received_on::text AS received FROM payments WHERE id=$1 FOR UPDATE', [p.id]);
}

export async function refund(db, user, input, paymentId) {
  const p = await payment(db, user, paymentId);
  requireValue(!p.reversed_at, 'Pembayaran sudah dibalik.', 409);
  const { refunded } = await one(db, 'SELECT COALESCE(SUM(amount),0)::text AS refunded FROM refunds WHERE payment_id=$1', [p.id]);
  const amount = integer(input.amount,'refund',1,MAX_RUPIAH);
  requireValue(amount <= Number(p.amount) - Number(p.allocated) - Number(refunded),
    'Nilai refund melebihi dana yang belum dialokasikan.', 409);
  const day = await moneyDate(db, user, input, p.received);
  const reason = string(input.reason, 'alasan refund', 300, true);
  const reference = string(input.reference, 'referensi refund', 120, true);
  const refundId = id();
  await db.query('INSERT INTO refunds (id,business_id,payment_id,amount,refunded_on,reason,reference) VALUES ($1,$2,$3,$4,$5,$6,$7)',
    [refundId,user.business_id,p.id,amount,day,reason,reference]);
  await audit(db, user, refundId, 'payment.refunded');
  return { id: refundId, invoiceId: p.invoice_id };
}

export async function reverse(db, user, input, paymentId) {
  const p = await payment(db, user, paymentId);
  requireValue(!p.reversed_at, 'Pembayaran sudah dibalik.', 409);
  const alreadyRefunded = await one(db,'SELECT 1 FROM refunds WHERE payment_id=$1 LIMIT 1',[p.id]);
  requireValue(!alreadyRefunded, 'Pembayaran yang sudah memiliki refund tidak dapat dibalik.', 409);
  const reason = string(input.reason, 'alasan pembalikan', 300, true);
  await db.query('UPDATE payments SET reversed_at=now(),reversal_reason=$2 WHERE id=$1',[p.id,reason]);
  await audit(db, user, p.id, 'payment.reversed');
  return { invoiceId: p.invoice_id };
}

export async function share(db, user, invoiceId) {
  const i = await existing(db, user, invoiceId, true);
  requireValue(i.status === 'issued', 'Tautan hanya tersedia untuk invoice terbit.', 409);
  const secret = token();
  await db.query(`INSERT INTO invoice_links (token_hash,business_id,invoice_id,expires_at)
    VALUES ($1,$2,$3,now()+interval '90 days')`, [hash(secret),user.business_id,i.id]);
  await audit(db, user, i.id, 'invoice.link_created');
  return { path: '/i/' + secret };
}
export async function revoke(db, user, invoiceId) {
  const i = await existing(db, user, invoiceId, true);
  await db.query('UPDATE invoice_links SET revoked_at=now() WHERE invoice_id=$1 AND revoked_at IS NULL',[i.id]);
  await audit(db, user, i.id, 'invoice.links_revoked');
  return { id: i.id };
}

export async function portal(db, secret) {
  requireValue(/^[\w-]{43}$/.test(secret),'Tautan tidak tersedia.',404);
  const i = await one(db, stats + ` WHERE i.status='issued' AND EXISTS (
    SELECT 1 FROM invoice_links l WHERE l.invoice_id=i.id AND l.token_hash=$1
      AND l.revoked_at IS NULL AND l.expires_at>now())`,[hash(secret)]);
  requireValue(i,'Tautan tidak tersedia atau sudah kedaluwarsa.',404);
  const profile = await one(db,'SELECT timezone FROM businesses WHERE id=$1',[i.business_id]);
  const result = normalize(i,profile.timezone);
  return { id: i.id, number: i.number, due: i.due, issued: i.issued,
    seller: { name: i.snapshot.seller.name, email: i.snapshot.seller.email, bank: i.snapshot.seller.bank },
    customer_name:i.customer_name, lines: i.lines, notes: i.notes, total: result.total, paid: result.paid,
    balance: result.balance, paymentStatus: result.paymentStatus, overdue: result.overdue, pdf_ready: i.pdf_ready };
}
