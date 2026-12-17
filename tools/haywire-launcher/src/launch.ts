import type { Main } from 'entry-script';
import type {
    ClassToConstructable,
    Container,
    GenericContainer,
    GenericHaywireId,
    HaywireIdType,
    IsClass,
    NonExtendable,
    OutputHaywireId,
} from 'haywire';
import EntryScript from 'entry-script';
import { identifier } from 'haywire';

/**
 * What `launch()` returns: an `EntryScript` subclass, to export as the module's `default`.
 * Its static `main(argv)` gets the id from the container and calls its `main(argv)`.
 *
 * @template Instance - what the container builds for the id: the entry class's instance, or the id's type
 */
export interface WrapperMain<Instance extends Main = Main> extends Main {
    /**
     * Gets the id from the container without calling `main`, to test the wiring.
     */
    getOriginal: () => Promise<Instance>;
}

/**
 * Error messages for each failed check, shown by TypeScript when `launch()` is called with
 * arguments that can't work.
 */
interface LaunchMessages {
    containerDoesNotOutputEntryScript: 'Error: the container has no binding for EntryScript. Pass your entry class or its id instead, e.g. launch(container, MyCli).';
    containerDoesNotOutputId: 'Error: the container has no binding for this id.';
    idIsNotMain: "Error: the id's type has no main(argv: string[]): Promise<void> method.";
    notAContainer: 'Error: launch() needs a haywire container, from createContainer().';
}

/**
 * `unknown` when there are no failures, otherwise an object requiring their messages.
 * Intersected with a parameter, so an invalid argument fails with a readable message, while the
 * parameter's generic stays inferable.
 *
 * @template Failures - keys of failed checks, `never` when valid
 */
type Invalid<Failures extends keyof LaunchMessages> = [Failures] extends [never]
    ? unknown
    : { error: LaunchMessages[Failures] };

type EntryContainerFailures<C extends GenericContainer> =
    C extends Container<infer U>
        ? [
              NonExtendable<
                  EntryScript,
                  ClassToConstructable<typeof EntryScript>['construct'],
                  null,
                  false,
                  false,
                  false
              >,
          ] extends U
            ? never
            : 'containerDoesNotOutputEntryScript'
        : 'notAContainer';
type EntryLauncher = <C extends GenericContainer>(
    container: C & Invalid<EntryContainerFailures<C>>,
    // eslint-disable-next-line unicorn/prefer-options-parameter -- The id to launch, as `container.getAsync(id)` takes it
    id?: undefined,
    options?: LaunchOptions
) => WrapperMain<EntryScript>;

/**
 * Id for what is passed to `launch()`: an id as is, or a class's id.
 *
 * @template IdOrClass - id or class passed to `launch()`
 */
type IdOf<IdOrClass> = IdOrClass extends GenericHaywireId
    ? IdOrClass
    : IdOrClass extends IsClass
      ? ClassToConstructable<IdOrClass>
      : never;

/**
 * What the container builds for an id: `launch()` requests its base id, so never `null` or `undefined`.
 *
 * @template Id - id passed to `launch()`, or a class's id
 */
type InstanceOf<Id extends GenericHaywireId> = NonNullable<HaywireIdType<OutputHaywireId<Id>>>;

type IdContainerFailures<C extends GenericContainer, Id extends GenericHaywireId> =
    | (C extends Container<infer O>
          ? [
                NonExtendable<
                    InstanceOf<Id>,
                    Id['construct'],
                    Id['annotations']['named'],
                    false,
                    false,
                    false
                >,
            ] extends O
              ? never
              : 'containerDoesNotOutputId'
          : 'notAContainer')
    | (InstanceOf<Id> extends Main ? never : 'idIsNotMain');
/**
 * Options for `launch()`.
 */
export interface LaunchOptions {
    /**
     * Dispose the container (`container.disposeAsync()`) once `main()` resolves or rejects, or when getting the
     * instance fails. Defaults to `false`, for a `main()` that returns while what it started (like a server) keeps running.
     *
     * If disposing fails after `main()` rejected, the script rejects with a `SuppressedError` of both, as `await using` does.
     */
    dispose?: boolean;
}

type IdLauncher = <C extends GenericContainer, IdOrClass extends GenericHaywireId | IsClass>(
    container: C,
    id: IdOrClass & Invalid<IdContainerFailures<C, IdOf<IdOrClass>>>,
    options?: LaunchOptions
) => WrapperMain<InstanceOf<IdOf<IdOrClass>> extends Main ? InstanceOf<IdOf<IdOrClass>> : Main>;

// Apart from the cast to the overloads below, since StrykerJS mutates nothing inside a cast
const launchUntyped = (
    container: AsyncDisposable & {
        getAsync: (val: unknown) => Promise<Main>;
    },
    // eslint-disable-next-line unicorn/prefer-options-parameter -- The id to launch, as `container.getAsync(id)` takes it
    id = EntryScript,
    { dispose = false }: LaunchOptions = {}
): WrapperMain =>
    /**
     * Anonymous class to be picked up as a subclass of EntryScript.
     */
    class extends EntryScript {
        /**
         * Get the Main implementation that was generated by container.
         *
         * @returns Main implementation
         */
        public static async getOriginal(): Promise<Main> {
            return container.getAsync(identifier(id).baseId());
        }
        public static override async main(argv: string[]): Promise<void> {
            if (!dispose) {
                const main = await this.getOriginal();
                await main.main(argv);
                return;
            }
            // What `await using` does, written out: swc would compile it to imports from `@swc/helpers`
            try {
                const main = await this.getOriginal();
                await main.main(argv);
            } catch (err) {
                try {
                    await container[Symbol.asyncDispose]();
                } catch (disposeErr) {
                    throw new SuppressedError(
                        disposeErr,
                        err,
                        'Disposing the container failed, after main() failed'
                    );
                }
                throw err;
            }
            await container[Symbol.asyncDispose]();
        }
    };

export const launch = launchUntyped as EntryLauncher & IdLauncher;
