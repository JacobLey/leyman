/**
 * Whether a number is above zero. Its test never tries zero, so `n >= 0` survives.
 *
 * @param n - any number
 * @returns whether it is positive
 */
export const isPositive = (n: number): boolean => n > 0;
