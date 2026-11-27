import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createApp } from '../server/app.mjs';
import { openDatabase } from '../server/db.mjs';
import { processPdf } from '../server/documents.mjs';
import { calculate } from '../shared/money.mjs';

test('pembulatan digunakan per baris sebelum menghitung diskon', () => {
  const input = { description:'Tata letak',quantity:'1.5',price:'10001',discountType:'percent',discountInput:'10',taxRate:'0' };
  assert.equal(calculate([input]).total,13502);
  assert.throws(()=>calculate([{...input,discountInput:'101'}]));
});

test('penerbitan, PDF, tautan dan pembayaran konsisten lintas sesi', async (t) => {
  const db = await openDatabase({path:'memory://'});
  const server = createApp(db).listen(0,'127.0.0.1');
  t.after(async () => {
    await new Promise((resolve)=>server.close(resolve));
    await db.close();
  });
  await new Promise((resolve)=>server.once('listening',resolve));
  let session='';
  async function call(path,{method='GET',body,key,auth=session,native=false,status=200,binary=false}={}) {
    const headers={};
    if (auth.startsWith('invoiceku_session=')) headers.Cookie=auth;
    else if (auth) headers.Authorization='Bearer '+auth;
    if (native) headers['X-InvoiceKu-Client']='android';
    if (body!==undefined) headers['Content-Type']='application/json';
    if (key) headers['Idempotency-Key']=key;
    const res=await fetch('http://127.0.0.1:'+server.address().port+'/api'+path,
      {method,headers,body:body===undefined?undefined:JSON.stringify(body)});
    const data=binary&&res.ok?Buffer.from(await res.arrayBuffer()):await res.json();
    assert.equal(res.status,status,JSON.stringify(data).slice(0,1500));
    return { data, cookie:res.headers.get('set-cookie')?.split(';')[0] };
  }
  const create = (path,body,options={})=>call(path,{method:'POST',body,key:randomUUID(),...options}).then((r)=>r.data);
  const address = { email:'owner@example.test',password:'sandi-panjang-satu' };
  const registered=await call('/auth/register',{method:'POST',body:{...address,name:'Studio Tes'}});
  session=registered.cookie;
  assert.ok(registered.data.recoveryCode);
  const android=await create('/auth/login',address,{native:true,auth:''});
  const other=await create('/auth/register',{email:'other@example.test',password:'sandi-panjang-dua',name:'Studio lain'},{native:true,auth:''});
  const me=(await call('/me')).data;
  const customer=await create('/customers',{name:'Pelanggan Lama',email:'client@example.test',address:'Alamat saat terbit'});
  const item=await create('/catalog',{name:'Desain',unit:'paket',price:'1000000'});
  const draftInput={customerId:customer.id,due:me.today,notes:'Transfer ke rekening tertera',
    lines:[{description:item.name,quantity:1,price:1000000,unit:'paket'}]};
  const draft=await create('/invoices',draftInput,{auth:android.token});
  const path='/invoices/'+draft.id;
  const updated=await call(path,{method:'PATCH',body:{...draftInput,version:1},key:randomUUID()});
  assert.equal(updated.data.version,2);
  await call(path,{method:'PATCH',body:{...draftInput,version:1},key:randomUUID(),status:409});
  await call(path,{auth:other.token,status:404});
  const draft2=await create('/invoices',draftInput);
  const [first,retry,second]=await Promise.all([
    create(path+'/issue',{version:2}),create(path+'/issue',{version:2},{ auth:android.token }),
    create('/invoices/'+draft2.id+'/issue',{version:1})
  ]);
  assert.equal(first.number,retry.number);
  assert.notEqual(first.number,second.number);
  assert.ok(await processPdf(db));
  await processPdf(db);
  const original=(await call(path+'/pdf',{binary:true})).data;
  assert.equal(original.subarray(0,5).toString(),'%PDF-');
  await call(path+'/pdf',{auth:other.token,status:404});
  await call('/customers/'+customer.id,{method:'PUT',body:{name:'Pelanggan Baru',archived:false}});
  assert.deepEqual((await call(path+'/pdf',{binary:true})).data,original);
  assert.equal((await call(path)).data.snapshot.customer.name,'Pelanggan Lama');
  const link=await create(path+'/links',{});
  const publicPath=link.path.replace('/i/','/public/');
  const currentReplay=(await db.query("SELECT 1 FROM operations WHERE scope LIKE 'links:%'")).rows;
  assert.equal(currentReplay.length,0);
  await db.query('INSERT INTO operations (business_id,scope,request_key,request_hash,response) VALUES ($1,$2,$3,$4,$5)',
    [me.profile.id,'links:'+draft.id,randomUUID(),'legacy',JSON.stringify(link)]);
  await db.exec(await readFile(new URL('../server/schema.sql',import.meta.url),'utf8'));
  const legacyReplay=(await db.query("SELECT 1 FROM operations WHERE scope LIKE 'links:%'")).rows;
  assert.equal(legacyReplay.length,0);
  assert.equal((await call(publicPath,{auth:''})).data.balance,1000000);
  const transfer={amount:400000,date:me.today,method:'Transfer bank'};
  const paymentKey=randomUUID();
  const entry=await create(path+'/payments',transfer,{key:paymentKey});
  const repeated=await create(path+'/payments',transfer,{key:paymentKey,auth:android.token});
  assert.equal(entry.id,repeated.id);
  await create(path+'/payments',{...transfer,amount:1000},{key:paymentKey,status:409});
  assert.equal((await call(path,{auth:android.token})).data.balance,600000);
  assert.equal((await call(publicPath,{auth:''})).data.paymentStatus,'partial');
  const receipt=(await call('/payments/'+entry.id+'/receipt',{binary:true})).data;
  assert.equal(receipt.subarray(0,5).toString(),'%PDF-');
  await call('/payments/'+entry.id+'/receipt',{auth:other.token,status:404});
  const partial2=await create(path+'/payments',{...transfer,amount:700000});
  assert.equal(partial2.available,100000);
  assert.equal(partial2.balance,0);
  await create(path+'/void',{reason:'Ada transaksi aktif'},{status:409});
  await create('/payments/'+partial2.id+'/reversals',{reason:'Salah mencatat nominal'});
  assert.equal((await call(path)).data.balance,600000);
  const corrected=await create(path+'/payments',{...transfer,amount:700000});
  await create('/payments/'+corrected.id+'/refunds',{amount:100001,date:me.today,reason:'Lebih bayar',reference:'Trx'},{status:409});
  await create('/payments/'+corrected.id+'/refunds',{amount:100000,date:me.today,reason:'Lebih bayar',reference:'Trx'});
  const settled=(await call(path)).data;
  assert.equal(settled.balance,0);
  assert.equal(settled.payments.find((p)=>p.id===corrected.id).available,0);
  assert.equal(settled.refunds.length,1);
  await create(path+'/revoke-links',{});
  await call(publicPath,{auth:'',status:404});
  await call(publicPath+'/pdf',{auth:'',status:404});
  const recovered=await create('/auth/recover',{...address,password:'sandi-yang-baru',code:registered.data.recoveryCode});
  assert.notEqual(recovered.recoveryCode,registered.data.recoveryCode);
  await call(path,{auth:android.token,status:401});
});

test('konfigurasi HTTPS mengamankan cookie dan membatasi asal browser', async (t) => {
  const db=await openDatabase({path:'memory://'});
  const publicOrigin='https://invoice.example.test';
  const server=createApp(db,{secure:true,publicOrigin,trustProxy:'loopback'}).listen(0,'127.0.0.1');
  t.after(async () => {
    await new Promise((resolve)=>server.close(resolve));
    await db.close();
  });
  await new Promise((resolve)=>server.once('listening',resolve));
  const base='http://127.0.0.1:'+server.address().port+'/api';
  const data={email:'tls@example.test',password:'sandi-untuk-uji-https',name:'Toko TLS'};
  const json={'Content-Type':'application/json'};
  const proxy={...json,'X-Forwarded-Proto':'https'};
  const register=(headers)=>fetch(base+'/auth/register',{method:'POST',headers,body:JSON.stringify(data)});
  assert.equal((await register(json)).status,403);
  assert.equal((await register({...proxy,Origin:'https://other.example.test'})).status,403);
  const valid=await register({...proxy,Origin:publicOrigin});
  assert.equal(valid.status,200);
  assert.match(valid.headers.get('Set-Cookie'),/; HttpOnly; Secure; SameSite=Lax/);
  assert.equal(valid.headers.get('Strict-Transport-Security'),'max-age=31536000');
  const checkLogin=(password)=>fetch(base+'/auth/login',{method:'POST',headers:{...proxy,Origin:publicOrigin},
    body:JSON.stringify({email:data.email,password})});
  for (let attempt=0; attempt<8; attempt++) {
    assert.equal((await checkLogin('sandi-uji-yang-salah')).status,401);
  }
  const throttled=await checkLogin(data.password);
  assert.equal(throttled.status,429);
  assert.ok(throttled.headers.get('Retry-After'));
});
