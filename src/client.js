import { Capacitor, CapacitorHttp } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';

export const native = Capacitor.isNativePlatform();
const session = sessionStorage;
session.removeItem('invoiceku-session');
let nativeToken;
const pendingInMemory = new Map();
for (const key of Object.keys(session).filter((key) => key.startsWith('invoiceku-op:'))) {
  const pending = JSON.parse(session.getItem(key) || 'null');
  if (typeof pending?.body === 'string') {
    pendingInMemory.set(key,pending);
    session.removeItem(key);
  }
}
export const hasNativeSession = () => Boolean(nativeToken);
const configuredOrigin = import.meta.env.VITE_API_ORIGIN || '';
export function origin() { return native ? localStorage.getItem('invoiceku-origin') || configuredOrigin : location.origin; }
function parseOrigin(value) {
  const url = new URL(value);
  const local = /^(?:localhost|\[::1\]|(?:10|127)\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+)$/.test(url.hostname);
  if (!(url.protocol === 'https:' || (url.protocol === 'http:' && local)) ||
      url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Isi alamat server, misalnya https://invoice.example.com.');
  }
  return url;
}
export function serverUrl(value) {
  const url = parseOrigin(value);
  if (origin() !== url.origin) clearSession();
  localStorage.setItem('invoiceku-origin',url.origin);
}

export function clearSession() {
  nativeToken = undefined;
  pendingInMemory.clear();
  for (const key of Object.keys(session)) if (key.startsWith('invoiceku-')) session.removeItem(key);
}
export function acceptLogin(response) {
  if (native && /^[\w-]{43}$/.test(response.token ?? '')) nativeToken = response.token;
}

const hex = (bytes) => Array.from(bytes, (byte) => byte.toString(16).padStart(2,'0')).join('');
function newKey() {
  return hex(crypto.getRandomValues(new Uint8Array(24)));
}

// Retain the retry key across reloads without storing invoice or payment form data.
async function pendingOperation(key, body) {
  const persisted = JSON.parse(session.getItem(key) || 'null');
  const previous = pendingInMemory.get(key) || persisted;
  const digest = crypto.subtle
    ? hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body))))
    : undefined;
  const same = digest && previous?.digest === digest || previous?.body === body;
  const requestKey = same ? previous.key : newKey();
  if (digest) session.setItem(key,JSON.stringify({ key:requestKey,digest }));
  else {
    session.removeItem(key);
    pendingInMemory.set(key,{ key:requestKey,body });
  }
  return requestKey;
}

export async function api(path, { method = 'GET', body, once = false } = {}) {
  const headers = { Accept:'application/json' };
  const encoded = body === undefined ? undefined : JSON.stringify(body);
  let storageKey;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (once) {
    storageKey = 'invoiceku-op:' + method + ':' + path;
    headers['Idempotency-Key'] = await pendingOperation(storageKey, encoded);
  }
  let status, data;
  try {
    if (native) {
      if (!origin()) { status=401; throw new Error('Isi alamat server terlebih dahulu.'); }
      headers['X-InvoiceKu-Client'] = 'android';
      if (nativeToken) headers.Authorization = 'Bearer ' + nativeToken;
      const response = await CapacitorHttp.request({ url:parseOrigin(origin()).origin+'/api'+path,method,headers,data:body,
        responseType:'json', connectTimeout:8000,readTimeout:15000, disableRedirects:true });
      status = response.status;
      data = response.data;
    } else {
      const response = await fetch('/api'+path,{ method,headers,body:encoded });
      status = response.status;
      data = await response.json();
    }
  } catch (error) {
    if (status === 401) throw Object.assign(error,{ status });
    throw new Error('Server tidak dapat dihubungi. Periksa koneksi dan coba lagi dengan data yang sama.');
  }
  if (storageKey && status < 500) {
    session.removeItem(storageKey);
    pendingInMemory.delete(storageKey);
  }
  if (status < 200 || status >= 300) throw Object.assign(new Error(data?.error || 'Permintaan gagal.'),{ status });
  return data;
}

export async function shareData(path) {
  if (!native) { window.location.assign('/api'+path); return; }
  const file = await api(path+'?format=base64');
  if (!/^[A-Za-z0-9_-]{1,64}\.pdf$/.test(file.name) || !file.data?.startsWith('JVBERi0')) {
    throw new Error('Berkas PDF tidak valid.');
  }
  const directory = Directory.Cache;
  const folder = 'invoice-share';
  const isolatedPath = folder+'/'+newKey()+'/'+file.name;
  const { uri } = await Filesystem.writeFile({ path:isolatedPath,data:file.data,directory,recursive:true });
  void cleanShareCache(folder,directory).catch(() => {});
  await Share.share({ title:file.name, files:[uri] });
}

async function cleanShareCache(folder,directory) {
  const { files } = await Filesystem.readdir({ path:folder,directory });
  const expired = files.filter((file) => file.type === 'directory' && /^[a-f0-9]{48}$/.test(file.name)
    && file.mtime && file.mtime < Date.now() - 86_400_000);
  await Promise.allSettled(expired.map((file) => Filesystem.rmdir({ path:folder+'/'+file.name,directory,recursive:true })));
}
export async function shareLink(url) {
  if (native) return Share.share({ title:'InvoiceKu',url });
  if (navigator.clipboard) await navigator.clipboard.writeText(url);
  else {
    const field = document.createElement('textarea');
    field.value=url;
    document.body.append(field);
    field.select();
    const copied=document.execCommand('copy');
    field.remove();
    if (!copied) throw new Error('Salin tautan dari kolom yang tersedia.');
  }
}
