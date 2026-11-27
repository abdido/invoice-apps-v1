import './style.css';
import { acceptLogin, api, clearSession, hasNativeSession, native, origin, serverUrl, shareData, shareLink } from './client.js';
import * as v from './views.js';

const root = document.querySelector('#app');
const toast = document.querySelector('#notice');
let toastTimer, state, renderCount=0, me, cachedRecovery='';
const fresh = () => ({ description:'',unit:'',quantity:'1',price:'0',discountType:'amount',discountInput:'0',taxRate:'0' });
const contents = (form) => Object.fromEntries(new FormData(form));
const post = (url,body={}) => api(url,{method:'POST',body,once:true});
const route = () => (location.hash.slice(1) || 'invoices').split('/');
const go = (name) => {
  if (location.hash === '#'+name) return render();
  location.hash = '#'+name;
};
function notice(message) {
  clearTimeout(toastTimer);
  toast.textContent=message;
  toast.hidden=false;
  toastTimer=setTimeout(()=>{ toast.hidden=true; },5000);
}
function fault(form,error) {
  const target=form.querySelector('[data-error]');
  if (!target) return notice(error.message);
  target.textContent=error.message;
  target.hidden=false;
}
function message(error) {
  return '<p class="form-error" role="alert">'+v.h(error.message)+'</p>';
}
function shell(content, section) {
  const links = { invoices:'Invoice',customers:'Pelanggan',catalog:'Katalog',settings:'Pengaturan' };
  return `<header class="site-head"><a class="brand" href="#invoices">InvoiceKu</a><nav aria-label="Menu utama">
    ${Object.entries(links).map(([k,text])=>`<a href="#${k}"${section===k?' aria-current="page"':''}>${text}</a>`).join('')}
    ${v.button('Keluar','logout','quiet')}</nav></header>${content}`;
}
function gate(type) {
  const title = { register:'Buat akun',recover:'Pulihkan akun',login:'Masuk' }[type];
  return `<section class="auth card"><div class="brand">InvoiceKu</div><h1>${title}</h1>
    <form id="account">
      ${native?v.field('Alamat server','server',origin(),'type="url" required placeholder="https://invoice.example.com"'):''}
      ${type==='register'?v.field('Nama usaha','name','','required maxlength="120" autocomplete="organization"'):''}
      ${v.field('Email','email','','type="email" required autocomplete="username"')}
      ${type==='recover'?v.field('Kode pemulihan','code','','required maxlength="64" autocomplete="off"'):''}
      ${v.field(type==='recover'?'Kata sandi baru':'Kata sandi','password','',
        'type="password" required maxlength="128" '+(type==='login'?'autocomplete="current-password"':'minlength="10" autocomplete="new-password"'))}
      ${v.formError}<button class="primary">${title}</button>
    </form><div class="actions">
    ${type==='login'?v.link('Buat akun','#register')+v.link('Pulihkan akun','#recover','quiet'):v.link('Kembali ke masuk','#login')}
    </div></section>`;
}
function modal(title, body, id, submit='Simpan') {
  const dialog=document.createElement('dialog');
  dialog.innerHTML=`<h2>${v.h(title)}</h2><form id="${id}">${body}${v.formError}
    <div class="actions">${submit?`<button class="primary">${v.h(submit)}</button>`:''}${v.button(submit?'Batal':'Tutup','close-dialog')}</div></form>`;
  dialog.addEventListener('close',()=>dialog.remove(),{once:true});
  root.append(dialog);
  dialog.showModal();
  return dialog;
}
function recoveryDialog() {
  if (!cachedRecovery) return;
  const d=modal('Simpan kode pemulihan',`<p>Simpan kode ini di tempat aman. Kode hanya ditampilkan saat akun dibuat atau dipulihkan.</p>
   ${v.field('Kode pemulihan','code',cachedRecovery,'readonly')}
   ${v.button('Salin kode','copy-code')}`,'recovery-code','');
  d.addEventListener('close',()=>{ cachedRecovery=''; },{once:true});
}
function settings() {
  const p=me.profile;
  return v.toolbar('Pengaturan usaha')+`<form id="settings" class="card">
    ${v.field('Nama usaha','name',p.name,'required maxlength="120"')}
    ${v.field('Email usaha','email',p.email,'type="email" maxlength="254"')}
    ${v.area('Alamat','address',p.address)}
    ${v.area('Instruksi transfer','bank',p.bank)}
    <div class="columns">${v.field('Prefiks nomor','prefix',p.prefix,'required maxlength="10" pattern="[A-Za-z0-9\\-]+"')}
    ${v.field('Tempo standar (hari)','terms',p.terms,'type="number" min="0" max="365" required')}</div>
    <label>Zona waktu<select name="timezone">
      ${Object.entries({'Asia/Jakarta':'WIB (Jakarta)','Asia/Makassar':'WITA (Makassar)','Asia/Jayapura':'WIT (Jayapura)'})
        .map(([k,label])=>`<option value="${k}"${v.selected(k,p.timezone)}>${label}</option>`).join('')}
    </select></label>${v.formError}<button class="primary">Simpan pengaturan</button>
  </form>`;
}
function masterPage(name, entries) {
  const customer=name==='customers';
  return v.toolbar(customer?'Pelanggan':'Katalog',v.button(customer?'Tambah pelanggan':'Tambah item','new-master','primary'))
    + `<section class="card">${entries.length?entries.map((x)=>`<div class="master-row"><div>
      <strong>${v.h(x.name)}</strong>${x.archived?' <span class="badge">Arsip</span>':''}
      <small>${customer?v.h([x.email,x.phone].filter(Boolean).join(' · ')):v.rp(x.price)+(x.unit?' / '+v.h(x.unit):'')}</small>
      </div><div class="actions">${v.button('Edit','edit-master:'+x.id)}
      ${v.button(x.archived?'Aktifkan':'Arsipkan','archive:'+x.id,'quiet')}</div></div>`).join('')
      :v.empty(customer?'Belum ada pelanggan.':'Belum ada item katalog.')}</section>`;
}
function detail(i) {
  let actions='';
  if (i.status==='draft') {
    actions=v.link('Edit draf','#edit/'+i.id)+v.button('Terbitkan','issue','primary');
  } else if (i.status==='issued') {
    actions=v.button('Catat pembayaran','pay','primary')+v.button('Bagikan tautan','link')
      +(i.pdf_ready?v.button(native?'Bagikan PDF':'Unduh PDF','pdf'):i.pdf_attempts>=4?v.button('Ulangi PDF','retry-pdf'):'<p class="muted" id="pdf-status">PDF sedang disiapkan…</p>')
      +v.button('Cabut tautan','revoke','quiet')+(!i.payments.some((p)=>!p.reversed_at)?v.button('Batalkan invoice','void','quiet danger'):'');
  } else {
    actions=v.link('Buat draf pengganti','#replace/'+i.id,'primary');
  }
  const payments=i.status==='draft'?'':`<section class="card"><h2>Riwayat pembayaran</h2>
    ${i.payments.length?i.payments.map((p)=>`<div class="master-row"><div>
      <strong>${v.rp(p.amount)}</strong>${p.reversed_at?' <span class="badge late">Dibalik</span>':''}
      <small>${v.day(p.received)} · ${v.h(p.method)}${p.reference?' · '+v.h(p.reference):''}</small>
      <small>Dialokasikan ${v.rp(p.reversed_at?0:p.allocated)} · Dana belum dialokasikan ${v.rp(p.available)}</small>
      ${p.reversal_reason?`<small>${v.h(p.reversal_reason)}</small>`:''}</div>
      <div class="actions">${v.button('Kuitansi','receipt:'+p.id)}
      ${p.available>0?v.button('Catat refund','refund:'+p.id):''}
      ${!p.reversed_at && Number(p.refunded)===0?v.button('Balikkan','reverse:'+p.id,'quiet danger'):''}</div></div>`).join('')
      :v.empty('Belum ada pembayaran.')}
      ${i.refunds.length?'<h2>Pengembalian dana</h2>'+i.refunds.map((r)=>`<p>${v.rp(r.amount)} · ${v.day(r.refunded)} · ${v.h(r.reference)} <small>${v.h(r.reason)}</small></p>`).join(''):''}</section>`;
  return v.toolbar(i.number || 'Pratinjau draf',v.link('Daftar invoice','#invoices'))+`<div class="actions">${v.badge(i)}${actions}</div>`+
    v.summary(i,me.profile,{customer:state.customer})+payments;
}
function due(initial, terms) {
  const day = new Date(initial+'T00:00:00Z');
  day.setUTCDate(day.getUTCDate()+Number(terms));
  return day.toISOString().slice(0,10);
}
async function render() {
  const generation=++renderCount;
  root.setAttribute('aria-busy','true');
  const [page,id]=route();
  let html, section='invoices';
  const isPublic=/^\/i\/([\w-]+)$/.exec(location.pathname);
  try {
    if (isPublic) {
      const path='/public/'+isPublic[1];
      const doc=await api(path);
      html=`<header class="site-head"><span class="brand">InvoiceKu</span></header>`+
        v.toolbar(doc.number,doc.pdf_ready?v.link('Unduh PDF','/api'+path+'/pdf','primary'):'')+
        v.badge(doc)+v.summary(doc,null,{portal:true});
      if (!doc.pdf_ready) html+='<p class="muted">PDF sedang disiapkan. Muat ulang halaman untuk mengunduh.</p>';
    } else if (['login','register','recover'].includes(page)) {
      html=gate(page);
    } else {
      if (native && !hasNativeSession()) return go('login');
      if (!me) me=await api('/me');
      if (page==='invoices') {
        const data=await api('/invoices');
        state={ page,data };
        const list=v.list(data.invoices,data.today);
        html=list.header+list.results+'</div></section>';
      } else if (page==='invoice') {
        const invoice=await api('/invoices/'+id);
        const customer=invoice.status==='draft'?(await api('/customers')).find((c)=>c.id===invoice.customer_id):undefined;
        state={ page,invoice,customer };
        html=detail(invoice);
        if (invoice.status==='issued' && !invoice.pdf_ready && invoice.pdf_attempts<4) watchPdf(id,generation);
      } else if (['new','edit','replace'].includes(page)) {
        const [customers,catalog,old,current]=await Promise.all([
          api('/customers'),api('/catalog'),id?api('/invoices/'+id):null,api('/me')
        ]);
        if ((page==='edit' && old?.status!=='draft') || (page==='replace' && old?.status!=='void')) return go('invoices');
        me=current;
        const draft={ id,version:page==='edit'?old.version:undefined,replacementOf:page==='replace'?id:undefined,
          customerId:old?.customer_id||'',due:page==='edit'?old.due:due(me.today,me.profile.terms),
          lines:old?.lines||[fresh()],notes:old?.notes||'' };
        state={ page,customers,catalog,draft };
        html=v.editor(draft,customers,catalog);
      } else if (['customers','catalog'].includes(page)) {
        const records=await api('/'+page);
        state={ page,records };
        section=page;
        html=masterPage(page,records);
      } else if (page==='settings') {
        section=page;
        html=settings();
      } else return go('invoices');
      html=shell(html,section);
    }
  } catch (error) {
    if (generation!==renderCount) return;
    if (!isPublic && error.status===401) {
      me=undefined;
      clearSession();
      return go('login');
    }
    html=(isPublic?'<header class="site-head"><span class="brand">InvoiceKu</span></header>':'')+message(error)
      +v.button('Coba lagi','reload')+(native?v.link('Pengaturan server','#login','quiet'):'');
  }
  if (generation!==renderCount) return;
  root.innerHTML=html;
  root.setAttribute('aria-busy','false');
  if (root.querySelector('#draft')) updateTotal();
  if (me && !isPublic && !['login','register','recover'].includes(page)) recoveryDialog();
}
async function watchPdf(id,generation) {
  for (let n=0;n<18;n++) {
    await new Promise((resolve)=>setTimeout(resolve,1600));
    if (generation!==renderCount) return;
    try {
      const invoice=await api('/invoices/'+id);
      if (generation!==renderCount) return;
      if (invoice.pdf_ready || invoice.pdf_attempts>=4) {
        const label=root.querySelector('#pdf-status');
        if (label) label.outerHTML=invoice.pdf_ready?v.button(native?'Bagikan PDF':'Unduh PDF','pdf'):v.button('Ulangi PDF','retry-pdf');
        return;
      }
    } catch { break; }
  }
  const label=root.querySelector('#pdf-status');
  if (generation===renderCount && label) label.outerHTML=v.button('Periksa status PDF','reload');
}
function readDraft() {
  const form=root.querySelector('#draft');
  const { customerId,due,notes }=contents(form);
  const lines=[...form.querySelectorAll('fieldset.line')].map((line)=>Object.fromEntries(
    [...line.querySelectorAll('input,select')].map((input)=>[input.name,input.value])));
  return Object.assign(state.draft,{ customerId,due,notes,lines });
}
function updateTotal() {
  const draft=readDraft();
  root.querySelector('#draft-total').textContent=v.lastTotal(draft.lines);
}
function updateLines() {
  root.querySelector('#lines').innerHTML=v.lineItems(state.draft.lines);
  updateTotal();
}
function recordDialog(record) {
  const customer=state.page!=='catalog';
  modal(record?'Edit '+(customer?'pelanggan':'item'):'Tambah '+(customer?'pelanggan':'item'),
    (customer?v.customerFields(record):v.catalogFields(record))+
    (record?`<input type="hidden" name="recordId" value="${v.h(record.id)}">`:''),'record');
}
function paymentDialog() {
  const i=state.invoice;
  modal('Catat pembayaran',`<p>Sisa invoice ${v.rp(i.balance)}. Kelebihan pembayaran dicatat sebagai dana belum dialokasikan.</p>`
    +v.field('Jumlah diterima (Rp)','amount',i.balance||'','inputmode="numeric" pattern="[0-9]+" required')
    +v.field('Tanggal diterima','date',i.today,`type="date" min="${v.h(i.issued)}" max="${v.h(i.today)}" required`)
    +'<label>Metode<select name="method"><option>Transfer bank</option><option>Tunai</option><option>Lainnya</option></select></label>'
    +v.field('Referensi','reference','','maxlength="120"'),'payment','Catat pembayaran');
}
function refundDialog(p) {
  modal('Catat refund',`<p>Dana tersedia ${v.rp(p.available)}. Catat setelah transfer pengembalian dilakukan.</p>`
    +v.field('Jumlah refund (Rp)','amount',p.available,'inputmode="numeric" pattern="[0-9]+" required')
    +v.field('Tanggal refund','date',state.invoice.today,`type="date" min="${v.h(p.received)}" max="${v.h(state.invoice.today)}" required`)
    +v.field('Referensi refund','reference','','required maxlength="120"')
    +v.field('Alasan refund','reason','','required maxlength="300"')
    +`<input type="hidden" name="paymentId" value="${v.h(p.id)}">`,'refund','Catat refund');
}
function confirmAction(title, text, endpoint, extras='') {
  modal(title,`<p>${v.h(text)}</p><input type="hidden" name="endpoint" value="${v.h(endpoint)}">`+extras,'confirm',title);
}
const reason = (title) => v.field(title,'reason','','required maxlength="300"');
const invoiceUrl = () => '/invoices/'+state.invoice.id;

async function action(name) {
  const [cmd,id]=name.split(':');
  switch (cmd) {
    case 'reload': return render();
    case 'close-dialog': return root.querySelector('dialog')?.close();
    case 'copy-code': {
      const codeField=root.querySelector('dialog input');
      if (native) return notice('Tekan lama kode untuk menyalinnya.');
      codeField.select();
      if (navigator.clipboard) await navigator.clipboard.writeText(codeField.value);
      else if (!document.execCommand('copy')) return notice('Salin kode yang dipilih.');
      return notice('Kode disalin.');
    }
    case 'logout':
      await api('/logout',{ method:'POST',body:{} });
      me=undefined; clearSession(); return go('login');
    case 'add-line':
      readDraft();
      if (state.draft.lines.length>=50) return notice('Maksimal 50 item.');
      state.draft.lines.push(fresh()); updateLines();
      return [...root.querySelectorAll('fieldset.line')].at(-1).querySelector('input')?.focus();
    case 'new-customer': case 'new-master': return recordDialog();
    case 'edit-master': return recordDialog(state.records.find((r)=>r.id===id));
    case 'archive': {
      const entry=state.records.find((r)=>r.id===id);
      await api('/'+state.page+'/'+id,{method:'PUT',body:{ ...entry,archived:!entry.archived }});
      notice(entry.archived?'Data diaktifkan.':'Data diarsipkan.');
      return render();
    }
    case 'issue': return confirmAction('Terbitkan invoice','Nomor final akan diberikan dan rincian invoice dikunci.',invoiceUrl()+'/issue',
      `<input type="hidden" name="version" value="${v.h(state.invoice.version)}">`);
    case 'void': return confirmAction('Batalkan invoice','Tautan pelanggan akan dicabut.',invoiceUrl()+'/void',reason('Alasan pembatalan'));
    case 'revoke': return confirmAction('Cabut semua tautan','Tautan lama berhenti memberi akses ke invoice ini.',invoiceUrl()+'/revoke-links');
    case 'pay': return paymentDialog();
    case 'refund': return refundDialog(state.invoice.payments.find((p)=>p.id===id));
    case 'reverse': return confirmAction('Balikkan pembayaran','Alokasi pembayaran akan dilepas dan kuitansi ditandai dibalik.',
      '/payments/'+id+'/reversals',reason('Alasan pembalikan'));
    case 'pdf': return shareData(invoiceUrl()+'/pdf');
    case 'receipt': return shareData('/payments/'+id+'/receipt');
    case 'retry-pdf': await api(invoiceUrl()+'/retry-pdf',{method:'POST',body:{}}); return render();
    case 'link': {
      const result=await api(invoiceUrl()+'/links',{ method:'POST',body:{} });
      if (!/^\/i\/[\w-]{43}$/.test(result.path)) throw new Error('Tautan pelanggan tidak valid.');
      const target=new URL(result.path,me.publicOrigin || origin());
      if (!['https:','http:'].includes(target.protocol)) throw new Error('Alamat portal pelanggan tidak valid.');
      const url=target.href;
      modal('Bagikan tautan invoice', '<p>Tautan memberi akses selama 90 hari. Anda dapat mencabutnya dari detail invoice.</p>'
        +v.field('Tautan pelanggan','share-url',url,'readonly')
        +v.button(native?'Bagikan':'Salin tautan','copy-link')
        +(native?'':` <a class="button secondary" href="https://wa.me/?text=${encodeURIComponent(url)}" target="_blank" rel="noopener noreferrer">WhatsApp</a>`
          +` <a class="button secondary" href="mailto:?subject=Invoice&amp;body=${encodeURIComponent(url)}">Email</a>`),'share-link','');
      return;
    }
    case 'copy-link':
      await shareLink(root.querySelector('dialog input').value);
      if (!native) notice('Tautan disalin.');
      return;
    default:
      if (/^line-\d+$/.test(cmd)) {
        readDraft();
        state.draft.lines.splice(Number(cmd.slice(5)),1);
        updateLines();
      }
  }
}
async function submit(form) {
  const body=contents(form);
  if (form.id==='account') {
    if (native) {
      try { serverUrl(body.server); } catch { throw new Error('Isi alamat server yang valid, misalnya https://invoice.example.com.'); }
      delete body.server;
    }
    const response=await api('/auth/'+route()[0],{method:'POST',body});
    acceptLogin(response);
    me=undefined;
    cachedRecovery=response.recoveryCode||'';
    return go('invoices');
  }
  if (form.id==='settings') {
    Object.assign(me,await api('/profile',{method:'PUT',body}));
    return notice('Pengaturan tersimpan.');
  }
  if (form.id==='record') {
    const inDraft=root.querySelector('#draft');
    const section=inDraft?'customers':state.page;
    const { recordId,...fields }=body;
    const record=state.records?.find((x)=>x.id===recordId);
    const saved=recordId
      ? await api('/'+section+'/'+recordId,{method:'PUT',body:{...fields,archived:record.archived}})
      : await post('/'+section,fields);
    form.closest('dialog').close();
    notice('Data tersimpan.');
    if (inDraft) {
      state.customers.push(saved);
      const select=inDraft.elements.namedItem('customerId');
      select.add(new Option(saved.name,saved.id,true,true));
      updateTotal();
      return;
    }
    return render();
  }
  if (form.id==='draft') {
    const { id, ...body }=readDraft();
    const saved=body.version?await api('/invoices/'+id,{method:'PATCH',body,once:true}):await post('/invoices',body);
    return go('invoice/'+saved.id);
  }
  if (form.id==='payment') {
    const payment=await post(invoiceUrl()+'/payments',body);
    notice(payment.available?'Pembayaran dicatat. Dana belum dialokasikan '+v.rp(payment.available)+'.':'Pembayaran dicatat.');
  }
  if (form.id==='refund') {
    const { paymentId,...input }=body;
    await post('/payments/'+paymentId+'/refunds',input);
    notice('Pengembalian dana dicatat.');
  }
  if (form.id==='confirm') {
    const { endpoint,...input }=body;
    const result=await post(endpoint,input);
    notice(result.number?'Invoice '+result.number+' terbit.':'Perubahan disimpan.');
  }
  form.closest('dialog')?.close();
  if (['confirm','payment','refund'].includes(form.id)) return render();
}
root.addEventListener('click', async (event)=>{
  const control=event.target.closest('button[data-action]');
  if (!control || control.disabled) return;
  control.disabled=true;
  try { await action(control.dataset.action); }
  catch (error) { notice(error.message); }
  finally { control.disabled=false; }
});
root.addEventListener('submit', async (event)=>{
  event.preventDefault();
  const form=event.target;
  if (form.id==='filter') return;
  const control=event.submitter;
  if (control?.disabled) return;
  if (control) control.disabled=true;
  if (form.querySelector('[data-error]')) form.querySelector('[data-error]').hidden=true;
  try { await submit(form); }
  catch (error) { fault(form,error); }
  finally { if (control) control.disabled=false; }
});
root.addEventListener('input',(event)=>{
  if (event.target.closest('#draft')) updateTotal();
  if (event.target.closest('#filter')) {
    const data=state.data;
    root.querySelector('#results').innerHTML=v.list(data.invoices,data.today,contents(event.target.form)).results;
  }
});
root.addEventListener('change',(event)=>{
  if (event.target.id==='catalog-pick' && event.target.value) {
    const draft=readDraft();
    if (draft.lines.length>=50 && draft.lines.at(-1).description) {
      event.target.value='';
      return notice('Maksimal 50 item.');
    }
    const c=state.catalog.find((x)=>x.id===event.target.value);
    const item={ ...fresh(),description:c.name,unit:c.unit,price:c.price };
    if (draft.lines.at(-1).description) draft.lines.push(item);
    else draft.lines[draft.lines.length-1]=item;
    updateLines();
    event.target.value='';
  }
});
window.addEventListener('hashchange',render);
render();
