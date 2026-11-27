import { calculate, money } from '../shared/money.mjs';

export const h = (value) => String(value ?? '').replace(/[&<>"']/g,(char) =>
  ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[char]);
export const rp = (value) => money.format(Number(value));
export const day = (date) => date ? new Intl.DateTimeFormat('id-ID',{dateStyle:'medium',timeZone:'UTC'}).format(new Date(date+'T00:00:00Z')) : '–';
export const empty = (message) => '<p class="empty">'+h(message)+'</p>';
export const toolbar = (title, action = '') => '<div class="toolbar"><h1>'+h(title)+'</h1>'+action+'</div>';
export const button = (label, action, css='secondary') => `<button type="button" class="${css}" data-action="${h(action)}">${h(label)}</button>`;
export const link = (label,href,css='secondary') => `<a class="button ${css}" href="${h(href)}">${h(label)}</a>`;
export const formError = '<p class="form-error" data-error role="alert" hidden></p>';
export const field = (label,name,value='',attributes='') => `<label>${h(label)}<input name="${name}" value="${h(value)}" ${attributes}></label>`;
export const area = (label,name,value='',max=500) => `<label>${h(label)}<textarea name="${name}" maxlength="${max}" rows="2">${h(value)}</textarea></label>`;
export const selected = (a,b) => a===b ? ' selected' : '';
export const statusLabel = (i) => i.status==='draft' ? 'Draf' : i.status==='void' ? 'Batal' :
  i.paymentStatus==='paid' ? 'Lunas' : i.overdue ? 'Terlambat' : i.paymentStatus==='partial' ? 'Dibayar sebagian' : 'Belum dibayar';

export function badge(i) {
  const status = statusLabel(i);
  return `<span class="badge ${i.overdue?'late':i.paymentStatus==='paid'?'paid':''}">${h(status)}</span>`;
}
export const customerFields = (c = {}) => field('Nama pelanggan','name',c.name,'required maxlength="120"')
  +'<div class="columns">'+field('Email','email',c.email,'type="email" maxlength="254"')
  +field('Telepon','phone',c.phone,'type="tel" maxlength="40"')+'</div>'+area('Alamat','address',c.address);
export const catalogFields = (c = {}) => field('Nama item','name',c.name,'required maxlength="120"')
  +'<div class="columns">'+field('Satuan','unit',c.unit,'placeholder="pcs, jam, paket" maxlength="25"')
  +field('Harga satuan (Rp)','price',c.price,'inputmode="numeric" pattern="[0-9]+" required')+'</div>';

export function list(invoices, date, { find='', filter='' } = {}) {
  const open = invoices.filter((i) => i.balance > 0);
  const late = open.filter((i) => i.overdue);
  const search = find.toLowerCase().trim();
  const shown = invoices.filter((i) => (!search || [i.number,i.customer_name].some((v) => v?.toLowerCase().includes(search)))
    && (!filter || (filter==='open'? i.balance>0:filter==='late'?i.overdue:filter==='paid'?i.paymentStatus==='paid':i.status===filter)));
  return { header: toolbar('Invoice',link('Buat invoice','#new','primary'))+`
    <div class="metrics">
      <div><span>Piutang terbuka</span><strong>${rp(open.reduce((sum,i)=>sum+i.balance,0))}</strong><small>${open.length} invoice</small></div>
      <div><span>Lewat jatuh tempo</span><strong>${rp(late.reduce((sum,i)=>sum+i.balance,0))}</strong><small>${late.length} invoice</small></div>
    </div>
    <section class="card"><h2>Daftar invoice</h2><p class="muted">${h(day(date))}</p>
    <form id="filter" class="filter" role="search">
      ${field('Cari invoice','find',find,'type="search" placeholder="Nomor atau nama pelanggan"')}
      <label>Status<select name="filter"><option value="">Semua status</option>${Object.entries({open:'Piutang terbuka',late:'Terlambat',paid:'Lunas',draft:'Draf',void:'Batal'}).map(([k,v])=>`<option value="${k}"${selected(filter,k)}>${v}</option>`).join('')}</select></label>
    </form><div id="results">`, results: shown.length ? `<div class="tablewrap"><table>
      <thead><tr><th>Invoice / pelanggan</th><th>Jatuh tempo</th><th>Status</th><th>Nilai / sisa</th></tr></thead>
      <tbody>${shown.map((i)=>`<tr><td><a href="#invoice/${h(i.id)}">${h(i.number || 'Draf invoice')}</a><small>${h(i.customer_name)}</small></td>
      <td>${day(i.due)}</td><td>${badge(i)}</td><td>${rp(i.total)}${i.balance>0?`<small>Sisa ${rp(i.balance)}</small>`:''}</td></tr>`).join('')}</tbody>
    </table></div>` : empty(invoices.length?'Tidak ada invoice yang cocok.':'Belum ada invoice. Gunakan Buat invoice untuk mulai.') };
}

export function lineItems(lines) {
  return lines.map((l,index)=>`<fieldset class="line"><legend>Item ${index+1}</legend>
    ${field('Uraian','description',l.description,'maxlength="300" required')}
    <div class="line-fields">
      ${field('Kuantitas','quantity',l.quantity,'type="number" inputmode="decimal" step="0.001" min="0.001" required')}
      ${field('Satuan','unit',l.unit,'maxlength="25"')}
      ${field('Harga satuan (Rp)','price',l.price,'inputmode="numeric" pattern="[0-9]+" required')}
      <label>Jenis diskon<select name="discountType"><option value="amount"${selected(l.discountType,'amount')}>Rupiah</option><option value="percent"${selected(l.discountType,'percent')}>Persen</option></select></label>
      ${field('Diskon','discountInput',l.discountInput,'type="number" min="0" step="0.01" inputmode="decimal" required')}
      ${field('Pajak (%)','taxRate',l.taxRate,'type="number" min="0" max="100" step="0.01" inputmode="decimal" required')}
    </div>${lines.length>1?button('Hapus item','line-'+index,'quiet'):''}</fieldset>`).join('');
}

export function editor(draft,customers,catalog) {
  return toolbar(draft.version?'Edit draf':'Buat invoice',link('Kembali',draft.version?'#invoice/'+draft.id:'#invoices'))+`
  <form id="draft" class="card">
    <div class="form-grid"><label>Pelanggan<select name="customerId" required><option value="">Pilih pelanggan</option>
    ${customers.filter((v)=>!v.archived||v.id===draft.customerId).map((v)=>`<option value="${h(v.id)}"${selected(v.id,draft.customerId)}>${h(v.name)}${v.archived?' (arsip)':''}</option>`).join('')}
    </select></label>${field('Jatuh tempo','due',draft.due,'type="date" required')}</div>
    <div class="actions">${button('Tambah pelanggan','new-customer')}</div>
    <div id="lines">${lineItems(draft.lines)}</div>
    <div class="actions">
      ${button('Tambah item','add-line')}
      ${catalog.some((v)=>!v.archived)?`<label class="catalog-pick">Ambil dari katalog<select id="catalog-pick"><option value="">Pilih item</option>
        ${catalog.filter((v)=>!v.archived).map((v)=>`<option value="${h(v.id)}">${h(v.name)}</option>`).join('')}</select></label>`:''}
    </div>
    ${area('Catatan untuk pelanggan','notes',draft.notes,1800)}
    <p class="total">Total <strong id="draft-total">–</strong></p>
    ${formError}<button class="primary">Simpan dan pratinjau</button>
  </form>`;
}

function lineSummary(lines) {
  return `<div class="items">${lines.map((l)=>`<div>
    <span><strong>${h(l.description)}</strong><small>${h(l.quantity)} ${h(l.unit)} × ${rp(l.price)}
    ${l.discount?' · Diskon '+rp(l.discount):''}${l.tax?' · Pajak '+rp(l.tax):''}</small></span>
    <strong>${rp(l.amount)}</strong></div>`).join('')}</div>`;
}

export function lastTotal(lines) {
  try { return rp(calculate(lines).total); } catch { return '–'; }
}

export function summary(i, profile, { portal=false, customer }={}) {
  const seller = portal?i.seller:i.snapshot?.seller || profile;
  const buyer = portal?{ name:i.customer_name }:i.snapshot?.customer || customer || { name:i.customer_name };
  return `<section class="card"><div class="columns details">
    <div><h2>Dari</h2><strong>${h(seller.name)}</strong>${seller.address?`<p class="preserve">${h(seller.address)}</p>`:''}
    ${seller.email?`<p>${h(seller.email)}</p>`:''}</div>
    <div><h2>Untuk</h2><strong>${h(buyer.name)}</strong>${buyer.address?`<p class="preserve">${h(buyer.address)}</p>`:''}
    ${buyer.email?`<p>${h(buyer.email)}</p>`:''}</div></div>
    <p>${i.issued?'Terbit '+day(i.issued)+' · ':''}Jatuh tempo ${day(i.due)}</p>
    ${lineSummary(i.lines)}
    <div class="amounts"><div><span>Total invoice</span><strong>${rp(i.total)}</strong></div>
    ${i.status==='issued'||portal?`<div><span>Sudah dibayar</span><strong>${rp(i.paid)}</strong></div>
      <div class="total"><span>Sisa tagihan</span><strong>${rp(i.balance)}</strong></div>`:''}</div>
    ${seller.bank?`<h2>Instruksi transfer</h2><p class="preserve">${h(seller.bank)}</p>`:''}
    ${i.notes?`<h2>Catatan</h2><p class="preserve">${h(i.notes)}</p>`:''}
    ${i.void_reason?`<p class="form-error">Alasan pembatalan · ${h(i.void_reason)}</p>`:''}
  </section>`;
}
