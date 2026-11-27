import Decimal from 'decimal.js';

export const money = new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', maximumFractionDigits: 0 });
export const MAX_RUPIAH = 999_999_999_999;

function decimal(value, maximum, places, label, minimum = 0) {
  if (!/^\d+(\.\d+)?$/.test(String(value))) throw new Error(label + ' harus berupa angka.');
  const number = new Decimal(value);
  if (number.decimalPlaces() > places || number.gt(maximum) || number.lt(minimum)) {
    throw new Error(label + ' di luar batas atau memiliki terlalu banyak angka desimal.');
  }
  return number;
}

export function calculate(lines) {
  if (!Array.isArray(lines) || !lines.length || lines.length > 50) throw new Error('Tambahkan 1–50 item.');
  let total = new Decimal(0);
  const result = lines.map((line, index) => {
    const item = 'Item ' + (index + 1) + ' · ';
    const description = String(line.description ?? '').trim();
    const unit = String(line.unit ?? '').trim();
    if (!description || description.length > 300 || unit.length > 25) throw new Error(item + 'periksa uraian dan satuan.');
    const quantity = decimal(line.quantity, 1_000_000, 3, item + 'kuantitas', 0.001);
    const price = decimal(line.price, MAX_RUPIAH, 0, item + 'harga');
    const gross = quantity.mul(price).toDecimalPlaces(0);
    if (gross.gt(MAX_RUPIAH)) throw new Error(item + 'nilai sebelum diskon melebihi batas.');
    const discountType = line.discountType ?? 'amount';
    if (!['amount', 'percent'].includes(discountType)) throw new Error(item + 'jenis diskon tidak sah.');
    const discountInput = decimal(line.discountInput ?? 0, discountType === 'percent' ? 100 : MAX_RUPIAH,
      discountType === 'percent' ? 2 : 0, item + 'diskon');
    const discount = discountType === 'percent' ? gross.mul(discountInput).div(100).toDecimalPlaces(0) : discountInput;
    if (discount.gt(gross)) throw new Error(item + 'diskon melebihi nilai item.');
    const base = gross.minus(discount);
    const taxRate = decimal(line.taxRate ?? 0, 100, 2, item + 'pajak');
    const tax = base.mul(taxRate).div(100).toDecimalPlaces(0);
    const amount = base.plus(tax);
    total = total.plus(amount);
    if (total.gt(MAX_RUPIAH)) throw new Error('Total invoice melebihi batas nilai.');
    return { description, unit, quantity: quantity.toString(), price: price.toNumber(), gross: gross.toNumber(),
      discountType, discountInput: discountInput.toString(), discount: discount.toNumber(),
      taxRate: taxRate.toString(), tax: tax.toNumber(), amount: amount.toNumber() };
  });
  return { lines: result, total: total.toNumber() };
}
