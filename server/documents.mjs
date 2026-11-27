import PDFDocument from 'pdfkit';
import { one } from './db.mjs';
import { money } from '../shared/money.mjs';

const currency = (amount) => money.format(Number(amount)).replace(/[\u00a0\u202f]/g, ' ');
const clean = (text) => String(text ?? '').replace(/[^\u0020-\u00ff\n]/gu, '?');
function collect(draw) {
  return new Promise((resolve, reject) => {
    const pdf = new PDFDocument({ size:'A4', margin:44, autoFirstPage:true });
    const chunks = [];
    pdf.on('data', (chunk) => chunks.push(chunk));
    pdf.on('end', () => resolve(Buffer.concat(chunks)));
    pdf.on('error', reject);
    draw(pdf);
    pdf.end();
  });
}

export function invoicePdf(i) {
  return collect((pdf) => {
    const { seller, customer } = i.snapshot;
    pdf.font('Helvetica-Bold').fontSize(27).fillColor('#124d40').text('INVOICE');
    pdf.fontSize(13).text(i.number);
    pdf.moveDown().font('Helvetica').fillColor('#161c19').fontSize(11);
    pdf.text('Terbit ' + i.issued + '  |  Jatuh tempo ' + i.due);
    pdf.moveDown().font('Helvetica-Bold').text('Dari ' + clean(seller.name));
    pdf.font('Helvetica').text(clean([seller.address,seller.email].filter(Boolean).join('\n')));
    pdf.moveDown().font('Helvetica-Bold').text('Untuk ' + clean(customer.name));
    pdf.font('Helvetica').text(clean([customer.address,customer.email].filter(Boolean).join('\n')));
    pdf.moveDown();
    for (const [index, item] of i.lines.entries()) {
      if (pdf.y > 690) pdf.addPage();
      pdf.font('Helvetica-Bold').text((index + 1) + '. ' + clean(item.description));
      pdf.font('Helvetica').text(clean(item.quantity + ' ' + item.unit) + ' × ' + currency(item.price)
        + '  |  Diskon ' + currency(item.discount) + '  |  Pajak ' + currency(item.tax)
        + '  |  ' + currency(item.amount));
      pdf.moveDown(0.5);
    }
    if (pdf.y > 690) pdf.addPage();
    pdf.moveDown().font('Helvetica-Bold').fontSize(17).text('Total ' + currency(i.total), { align:'right' });
    pdf.moveDown().fontSize(11);
    if (seller.bank) pdf.text('Instruksi transfer').font('Helvetica').text(clean(seller.bank)).moveDown();
    if (i.notes) pdf.font('Helvetica-Bold').text('Catatan').font('Helvetica').text(clean(i.notes));
  });
}

export function receiptPdf(i, p) {
  return collect((pdf) => {
    pdf.font('Helvetica-Bold').fontSize(26).fillColor('#124d40').text('KUITANSI');
    pdf.fontSize(14).text(i.number);
    if (p.reversed_at) pdf.fillColor('#992d25').text('PEMBAYARAN DIBALIK');
    pdf.moveDown().fillColor('#161c19').font('Helvetica').fontSize(12);
    for (const entry of [
      'Diterima oleh ' + clean(i.snapshot.seller.name),
      'Dari ' + clean(i.snapshot.customer.name),
      'Tanggal ' + p.received,
      'Penerimaan ' + currency(p.amount),
      'Dialokasikan ke invoice ' + currency(p.allocated),
      'Dana lebih saat diterima ' + currency(Number(p.amount)-Number(p.allocated)),
      'Metode ' + clean(p.method),
      'Referensi ' + clean(p.reference || '—'),
      'ID kuitansi ' + p.id
    ]) pdf.text(entry).moveDown(0.35);
    if (p.reversed_at) pdf.text('Alasan pembalikan ' + clean(p.reversal_reason));
  });
}

export async function processPdf(db) {
  return db.transaction(async (tx) => {
    const task = await one(tx, `SELECT f.invoice_id, f.attempts FROM invoice_files f
      WHERE f.content IS NULL AND f.attempts<4 AND f.retry_at<=now()
      ORDER BY f.retry_at LIMIT 1 FOR UPDATE SKIP LOCKED`);
    if (!task) return false;
    const invoice = await one(tx, 'SELECT *,due_date::text AS due,issue_date::text AS issued FROM invoices WHERE id=$1',[task.invoice_id]);
    let content;
    try { content = await invoicePdf(invoice); } catch (error) {
      console.error('PDF generation failed', error.message);
      await tx.query(`UPDATE invoice_files SET attempts=attempts+1,last_error='render',retry_at=now()+interval '10 seconds'
        WHERE invoice_id=$1`,[task.invoice_id]);
      return true;
    }
    await tx.query('UPDATE invoice_files SET content=$2,last_error=NULL WHERE invoice_id=$1',[task.invoice_id,content]);
    return true;
  });
}
