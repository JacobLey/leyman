import { xmlNamespace } from './nodes.js';

/**
 * Namespaces in scope at an element: those it declares, over those in scope at its parent. Each scope holds only
 * its own declarations, so reading a document takes no longer for having many of them, whether on one element
 * or on an element with many children.
 */
export class NamespaceScope {
    /**
     * What is in scope outside the root element: the `xml` prefix.
     */
    public static readonly root = new NamespaceScope(null, new Map([['xml', xmlNamespace]]));

    readonly #parent: NamespaceScope | null;
    readonly #declared: ReadonlyMap<string, string>;
    #record: Readonly<Record<string, string>> | null = null;

    private constructor(parent: NamespaceScope | null, declared: ReadonlyMap<string, string>) {
        this.#parent = parent;
        this.#declared = declared;
    }

    /**
     * The scope of a child element.
     *
     * @param declared - what the child declares: prefix to namespace name, the default namespace under `''`, and
     * bound to `''` when the child undeclares it
     * @returns the child's scope, this one when it declares nothing
     */
    public declare(declared: ReadonlyMap<string, string>): NamespaceScope {
        return declared.size === 0 ? this : new NamespaceScope(this, declared);
    }

    /**
     * The namespace name a prefix is bound to. It looks through the scopes outwards, which elements nest at most
     * 256 of.
     *
     * @param prefix - prefix, `''` for the default namespace
     * @returns the namespace name, `undefined` when the prefix isn't declared
     */
    public get(prefix: string): string | undefined {
        const namespace = this.#declared.get(prefix) ?? this.#parent?.get(prefix);
        return namespace === '' ? undefined : namespace;
    }

    /**
     * Every namespace in scope, built when first asked for: a document may have far more elements, each with all
     * the namespaces around it in scope, than anything reads this of.
     *
     * @returns prefix to namespace name, as a frozen plain object, the same one every time
     */
    public toRecord(): Readonly<Record<string, string>> {
        this.#record ??= Object.freeze(
            Object.fromEntries([...this.#all()].filter(([, namespace]) => namespace !== ''))
        );
        return this.#record;
    }

    /**
     * Every declaration in scope, an inner one in place of an outer one of its prefix.
     *
     * @returns prefix to namespace name, `''` for one undeclared
     */
    #all(): ReadonlyMap<string, string> {
        return this.#parent ? new Map([...this.#parent.#all(), ...this.#declared]) : this.#declared;
    }
}
