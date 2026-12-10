/**
 * The getter behind every typed array's `Symbol.toStringTag`, shared by them all through `%TypedArray%.prototype`. It
 * reads the array's internal name, so an object can't fake it with a property of its own, and it returns `undefined`
 * for anything that isn't a typed array, rather than throw.
 *
 * @see {@link https://tc39.es/ecma262/#sec-get-%typedarray%.prototype-%symbol.tostringtag%}
 */
// eslint-disable-next-line @typescript-eslint/unbound-method -- A getter taken to call on any value, which is its use
const typedArrayName = Object.getOwnPropertyDescriptor(
    Object.getPrototypeOf(Uint8Array.prototype) as object,
    Symbol.toStringTag
)!.get!;

/**
 * Whether a value is a `Uint8Array`, from this realm or another (an iframe, a `node:vm` context), where `instanceof
 * Uint8Array` only finds this realm's. A subclass such as Node.js's `Buffer` is one too, and a `Uint8ClampedArray`
 * isn't.
 *
 * @param value - value the caller passed
 * @returns true for a `Uint8Array`
 */
export const isUint8Array = (value: unknown): value is Uint8Array =>
    typedArrayName.call(value) === 'Uint8Array';
