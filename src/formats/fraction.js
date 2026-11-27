/** Exact chart positions. Never round musical beats through PCM samples. */
export class Fraction {
  n;
  d;
  constructor(n, d = 1) {
    let numerator = BigInt(n),
      denominator = BigInt(d);
    if (!denominator) throw Error('Invalid beat denominator');
    if (denominator < 0n) {
      numerator = -numerator;
      denominator = -denominator;
    }
    const divisor = gcd(numerator, denominator);
    this.n = numerator / divisor;
    this.d = denominator / divisor;
  }
  static number(value) {
    if (!Number.isFinite(value)) throw Error('Invalid chart number');
    const [mantissa, exponent = '0'] = String(value).toLowerCase().split('e');
    const places = (mantissa.split('.')[1]?.length ?? 0) - Number(exponent);
    const digits = BigInt(mantissa.replace('.', ''));
    return places >= 0
      ? new Fraction(digits, 10n ** BigInt(places))
      : new Fraction(digits * 10n ** BigInt(-places));
  }
  static beat(value) {
    if (
      !Array.isArray(value) ||
      value.length !== 3 ||
      !value.every((v) => typeof v === 'number' && Number.isSafeInteger(v)) ||
      value[2] <= 0
    )
      throw Error('Invalid Malody beat');
    return new Fraction(
      BigInt(value[0]) * BigInt(value[2]) + BigInt(value[1]),
      value[2],
    );
  }
  add(b) {
    return new Fraction(this.n * b.d + b.n * this.d, this.d * b.d);
  }
  sub(b) {
    return new Fraction(this.n * b.d - b.n * this.d, this.d * b.d);
  }
  mul(b) {
    return new Fraction(this.n * b.n, this.d * b.d);
  }
  div(b) {
    return new Fraction(this.n * b.d, this.d * b.n);
  }
  compare(b) {
    const v = this.n * b.d - b.n * this.d;
    return v < 0n ? -1 : v > 0n ? 1 : 0;
  }
  number() {
    return Number(this.n) / Number(this.d);
  }
  beat() {
    let whole = this.n / this.d;
    if (this.n < 0n && this.n % this.d) whole--;
    const values = [whole, this.n - whole * this.d, this.d].map(Number);
    if (
      !values.every(Number.isSafeInteger) ||
      values.some((v) => Math.abs(v) > 2147483647)
    )
      throw Error('Beat exceeds Malody integer range');
    return values;
  }
}
export function gcd(a, b) {
  a = a < 0n ? -a : a;
  while (b) {
    const remainder = a % b;
    a = b;
    b = remainder;
  }
  return a || 1n;
}
export const ZERO = new Fraction(0);
export const FOUR = new Fraction(4);
