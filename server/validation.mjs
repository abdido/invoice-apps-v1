import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
const scryptAsync = promisify(scrypt);

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
export function requireValue(condition, message, status = 400) {
  if (!condition) throw new HttpError(status, message);
}
export const hash = (value) => createHash('sha256').update(value).digest('hex');
export const token = () => randomBytes(32).toString('base64url');
export { randomUUID as id };

export function string(value, label, max, required = false) {
  requireValue(value === undefined || typeof value === 'string', label + ' tidak valid.');
  const result = (value ?? '').trim();
  requireValue(result.length <= max && (!required || result.length > 0), 'Periksa ' + label + '.');
  return result;
}
export function email(value, required = false) {
  const result = string(value, 'email', 254, required).toLowerCase();
  requireValue(!result || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(result), 'Alamat email tidak valid.');
  return result;
}
export function uuid(value) {
  requireValue(typeof value === 'string' && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value), 'Data tidak ditemukan.', 404);
  return value;
}
export function integer(value, label, min, max) {
  requireValue(/^\d+$/.test(String(value)), label + ' harus berupa bilangan bulat.');
  const number = Number(value);
  requireValue(Number.isSafeInteger(number) && number >= min && number <= max, 'Periksa nilai ' + label + '.');
  return number;
}
export function date(value, label) {
  requireValue(typeof value === 'string' && /^20\d{2}-\d{2}-\d{2}$/.test(value), 'Periksa ' + label + '.');
  const parsed = new Date(value + 'T00:00:00Z');
  requireValue(!Number.isNaN(+parsed) && parsed.toISOString().slice(0, 10) === value, 'Periksa ' + label + '.');
  return value;
}
export function today(timeZone) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts();
  return ['year', 'month', 'day'].map((part) => parts.find((p) => p.type === part).value).join('-');
}
export async function passwordHash(password, salt = randomBytes(16).toString('hex')) {
  const key = await scryptAsync(password, salt, 64);
  return salt + ':' + key.toString('hex');
}
export async function checkPassword(password, stored) {
  const candidate = await passwordHash(password, stored?.split(':')[0] || 'invalid-account');
  return Boolean(stored) && timingSafeEqual(Buffer.from(candidate), Buffer.from(stored));
}
