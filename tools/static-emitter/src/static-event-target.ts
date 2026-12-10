import type * as Types from './lib/types.js';

// The native parameter types are named through `EventTarget`, because `@types/node` doesn't declare
// `AddEventListenerOptions` or `EventListenerOrEventListenerObject` globally.
type NativeListener = Parameters<EventTarget['addEventListener']>[1];

/**
 * `EventTarget` that only accepts declared events.
 *
 * Events are declared as a map of event name to either an `Event` subclass, or a detail value
 * that is dispatched as a `TypedCustomEvent`.
 *
 * @template Events map of event name to event or detail
 */
export class StaticEventTarget<Events extends Types.EventMap = Types.NoEvents> extends EventTarget {
    /**
     * Typed `EventTarget.addEventListener`.
     *
     * @param type - event name
     * @param listener - callback or `handleEvent` object
     * @param options - native listener options
     */
    public override addEventListener<K extends Types.EventName<Events>>(
        type: K,
        listener: Types.TypedEventListener<Events, K> | null,
        options?: Parameters<EventTarget['addEventListener']>[2]
    ): void {
        super.addEventListener(type, listener as NativeListener, options);
    }

    /**
     * Typed `EventTarget.removeEventListener`.
     *
     * @param type - event name
     * @param listener - callback or `handleEvent` object
     * @param options - native listener options
     */
    public override removeEventListener<K extends Types.EventName<Events>>(
        type: K,
        listener: Types.TypedEventListener<Events, K> | null,
        options?: Parameters<EventTarget['removeEventListener']>[2]
    ): void {
        super.removeEventListener(type, listener as NativeListener, options);
    }

    /**
     * Typed `EventTarget.dispatchEvent`.
     *
     * Generic over the event, so the union of declared events is only its constraint and never a contextual type:
     * `new TypedCustomEvent('name')` without a detail is inferred as `TypedCustomEvent<'name', null>` and checked
     * against `name`'s detail, rather than having its detail inferred from every declared event.
     *
     * @param event - declared event
     * @returns `false` if a listener called `preventDefault()` on a cancelable event
     * @template Dispatched the argument's own type, which must be a declared event
     */
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- keeps the event union out of the argument's inference, see above
    public override dispatchEvent<Dispatched extends Types.AnyEventOf<Events>>(
        event: Dispatched
    ): boolean {
        return super.dispatchEvent(event);
    }
}
