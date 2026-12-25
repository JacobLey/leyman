/**
 * Wait for every promise, and give their values, or fail with the first error in the order of the promises. With
 * `Promise.all`, which error that is depends on which one happens to settle first.
 *
 * @param promises - to wait for
 * @returns their values
 * @rejects with the error of the first promise that rejects
 */
export const settleInOrder = async <T>(promises: readonly Promise<T>[]): Promise<T[]> => {
    const settled = await Promise.allSettled(promises);
    return settled.map(result => {
        if (result.status === 'rejected') {
            throw result.reason;
        }
        return result.value;
    });
};
