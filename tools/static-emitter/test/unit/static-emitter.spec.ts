import type { EventMap, NoEvents } from 'static-emitter';
import { getEventListeners, on, once } from 'node:events';
import { expectTypeOf } from 'expect-type';
import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { StaticEmitter, StaticEventTarget, TypedCustomEvent } from 'static-emitter';
import { CustomEmitter } from '#test/data/custom-emitter.js';
import { ServerEvent } from '#test/data/server-event.js';

suite('StaticEmitter', () => {
    test('Extends StaticEventTarget', () => {
        expect(new StaticEmitter()).to.be.an.instanceOf(StaticEventTarget);
    });

    test('Only detail events are allowed in helpers', () => {
        const emitter = new CustomEmitter();

        // @ts-expect-error
        emitter.on('bar', () => {});
        // @ts-expect-error
        emitter.emit('bar', new ServerEvent('bar', '<server-data>'));
        // @ts-expect-error
        emitter.emit('foo', 456);
    });

    test('Subclasses can extend events via generic', () => {
        /**
         * @override
         * @template Events additional events
         */
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the generic is the extension point under test
        class BaseEmitter<Events extends EventMap = NoEvents> extends StaticEmitter<
            Events & { base: string }
        > {
            public emitOwn(): void {
                // The README's subclass pattern rests on this: while `Events` is open, a subclass could
                // redeclare `base`, so the base class can't emit it through `this`.
                // @ts-expect-error
                this.emit('base', '<base>');
            }
        }
        /**
         * @override
         */
        class ChildEmitter extends BaseEmitter<{ child: number }> {
            public start(): void {
                this.emit('base', '<base>');
                this.emit('child', 1);
            }
        }

        const emitter = new ChildEmitter();
        const received: unknown[] = [];
        emitter.on('base', detail => {
            expectTypeOf(detail).toEqualTypeOf<string>();
            received.push(detail);
        });
        emitter.on('child', detail => {
            expectTypeOf(detail).toEqualTypeOf<number>();
            received.push(detail);
        });
        emitter.start();
        emitter.emitOwn();

        expect(received).to.deep.equal(['<base>', 1, '<base>']);
    });

    suite('Node.js events helpers', () => {
        // `events.once()` and `events.on()` call `.on`/`.once` when an object has an `on` method, and only fall
        // back to `addEventListener` otherwise. They remove listeners with `removeListener`, which a
        // `StaticEmitter` lacks, and the `removeEventListener` fallback can't find the wrapper `.on` registered:
        // https://github.com/nodejs/node/blob/v22.12.0/lib/events.js#L1021-L1043
        // `once()` also adds an `error` listener to anything with a `.once` method:
        // https://github.com/nodejs/node/blob/v22.12.0/lib/events.js#L997-L1001
        // These tests pin that behavior, which the README documents, so a change in Node.js is noticed.

        test('`once()` resolves with the detail and event, and leaves an `error` listener', async () => {
            const emitter = new CustomEmitter();

            const result = once(emitter, 'foo');
            emitter.emit('foo', 123);
            const args: unknown[] = await result;
            const [detail, event] = args;

            expect(detail).to.equal(123);
            expect(event).to.be.an.instanceOf(TypedCustomEvent);
            expect(getEventListeners(emitter, 'foo')).to.have.length(0);
            expect(getEventListeners(emitter, 'error')).to.have.length(1);
        });

        test('An aborted `on()` leaves its listener', async () => {
            const emitter = new CustomEmitter();
            const controller = new AbortController();

            const iterator = on(emitter, 'foo', { signal: controller.signal });
            controller.abort();

            await expect(iterator.next()).to.be.rejected.and.eventually.have.property(
                'name',
                'AbortError'
            );
            expect(getEventListeners(emitter, 'foo')).to.have.length(1);
        });
    });

    test('Events can be an interface', () => {
        interface Events {
            data: string;
            server: ServerEvent<'server'>;
        }
        const emitter = new StaticEmitter<Events>();
        const received: string[] = [];

        emitter.on('data', detail => {
            expectTypeOf(detail).toEqualTypeOf<string>();
            received.push(detail);
        });
        emitter.emit('data', '<data>');

        expect(received).to.deep.equal(['<data>']);
    });

    suite('on', () => {
        test('Receives detail and event', () => {
            const emitter = new CustomEmitter();
            const received: unknown[] = [];

            emitter.on('data', (detail, event) => {
                expectTypeOf(detail).toEqualTypeOf<{ myData: string }>();
                expectTypeOf(event).toEqualTypeOf<TypedCustomEvent<'data', { myData: string }>>();
                received.push(detail, event.type, event instanceof TypedCustomEvent);
            });
            emitter.emit('data', { myData: '<my-data>' });

            expect(received).to.deep.equal([{ myData: '<my-data>' }, 'data', true]);
        });

        test('Visible to native listeners', () => {
            const emitter = new CustomEmitter();
            const received: number[] = [];

            emitter.addEventListener('foo', event => {
                received.push(event.detail);
            });
            emitter.emit('foo', 123);

            expect(received).to.deep.equal([123]);
        });

        test('Registers the same listener each time', () => {
            const emitter = new CustomEmitter();
            let count = 0;
            const listener = (): void => {
                ++count;
            };

            emitter.on('foo', listener);
            emitter.on('foo', listener);
            emitter.emit('foo', 123);

            expect(count).to.equal(2);
        });

        test('Returns unsubscribe', () => {
            const emitter = new CustomEmitter();
            let count = 0;

            const unsubscribe = emitter.on('foo', () => {
                ++count;
            });
            emitter.emit('foo', 123);
            unsubscribe();
            emitter.emit('foo', 123);

            expect(count).to.equal(1);
        });

        test('Unsubscribes on abort', () => {
            const emitter = new CustomEmitter();
            const controller = new AbortController();
            let count = 0;

            emitter.on(
                'foo',
                () => {
                    ++count;
                },
                { signal: controller.signal }
            );
            controller.abort();
            emitter.emit('foo', 123);

            expect(count).to.equal(0);
        });

        test('Never subscribes with an aborted signal', () => {
            const emitter = new CustomEmitter();
            let count = 0;

            const unsubscribe = emitter.on(
                'foo',
                () => {
                    ++count;
                },
                { signal: AbortSignal.abort() }
            );
            emitter.emit('foo', 123);

            expect(count).to.equal(0);
            expect(unsubscribe).to.not.throw();
        });
    });

    suite('A long-lived signal keeps nothing of a listener that is gone', () => {
        const { signal } = new AbortController();

        test('Unsubscribed', () => {
            const emitter = new CustomEmitter();
            const unsubscribe = emitter.on('foo', () => {}, { signal });
            unsubscribe();

            expect(getEventListeners(signal, 'abort')).to.deep.equal([]);
        });

        test('Called once', () => {
            const emitter = new CustomEmitter();
            emitter.once('foo', () => {}, { signal });
            emitter.emit('foo', 123);

            expect(getEventListeners(signal, 'abort')).to.deep.equal([]);
        });

        test('Never added, as the signal was already aborted', () => {
            const emitter = new CustomEmitter();
            const aborted = AbortSignal.abort();
            emitter.on('foo', () => {}, { signal: aborted });

            expect(getEventListeners(emitter, 'foo')).to.deep.equal([]);
            expect(getEventListeners(aborted, 'abort')).to.deep.equal([]);
        });
    });

    suite('once', () => {
        test('Only invoked once', () => {
            const emitter = new CustomEmitter();
            let count = 0;

            emitter.once('foo', () => {
                ++count;
            });
            emitter.emit('foo', 123);
            emitter.emit('foo', 123);

            expect(count).to.equal(1);
        });
    });

    suite('next', () => {
        test('Resolves with next detail', async () => {
            const emitter = new CustomEmitter();

            const next = emitter.next('data');
            emitter.emit('data', { myData: '<my-data>' });

            expectTypeOf(next).toEqualTypeOf<Promise<{ myData: string }>>();
            await expect(next).to.eventually.deep.equal({ myData: '<my-data>' });
        });

        test('Releases signal after resolving', async () => {
            const emitter = new CustomEmitter();
            const controller = new AbortController();

            const next = emitter.next('foo', { signal: controller.signal });
            emitter.emit('foo', 123);

            expect(getEventListeners(controller.signal, 'abort')).to.deep.equal([]);
            controller.abort();

            await expect(next).to.eventually.equal(123);
        });

        test('Rejects when aborted', async () => {
            const emitter = new CustomEmitter();
            const controller = new AbortController();
            const reason = new Error('<aborted>');

            const next = emitter.next('foo', { signal: controller.signal });
            controller.abort(reason);

            expect(getEventListeners(controller.signal, 'abort')).to.deep.equal([]);
            expect(getEventListeners(emitter, 'foo')).to.deep.equal([]);
            await expect(next).to.be.rejectedWith(reason);
        });

        test('Rejects when already aborted', async () => {
            const emitter = new CustomEmitter();
            const reason = new Error('<aborted>');

            await expect(
                emitter.next('foo', { signal: AbortSignal.abort(reason) })
            ).to.be.rejectedWith(reason);
        });
    });

    suite('emit', () => {
        test('Detail is optional when it accepts undefined', () => {
            const emitter = new CustomEmitter();
            const received: unknown[] = [];

            emitter.on('ready', detail => {
                received.push(detail);
            });
            emitter.emit('ready');

            expect(received).to.deep.equal([undefined]);
        });

        test('Detail is otherwise required', () => {
            const emitter = new CustomEmitter();

            // @ts-expect-error
            emitter.emit('foo');
        });
    });
});
