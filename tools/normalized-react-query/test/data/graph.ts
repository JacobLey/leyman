import type { Infinite, Resource } from 'normalized-react-query';
import { infinite, resource } from 'normalized-react-query';

export interface Node {
    readonly id: string;
    readonly links: readonly string[];
}

export interface Graph {
    readonly nodes: Resource<{ id: string }, Node, unknown[], string[]>;
    readonly pages: Infinite<{ id: string }, number, Node, unknown[], string[]>;
    /**
     * How often each node was loaded.
     */
    readonly fetches: Readonly<Record<string, number>>;
    /**
     * How often each node was propagated.
     */
    readonly propagations: Readonly<Record<string, number>>;
}

/**
 * Resources that link to each other as `edges` says, counting what happens to each node. Each node is one page of an
 * `infinite` if its id starts with `pages-`, and a `resource` otherwise.
 *
 * @param edges - ids each node links to. A node that isn't a key fails to load.
 * @param options - how some nodes are linked
 * @param options.isolated - nodes that are linked with `isolateErrors`
 * @returns root resource, and counts by node id
 */
export const createGraph = (
    edges: Readonly<Record<string, readonly string[]>>,
    { isolated = [] }: { isolated?: readonly string[] } = {}
): Graph => {
    const fetches: Record<string, number> = {};
    const propagations: Record<string, number> = {};

    const load = async (id: string): Promise<Node> => {
        fetches[id] = (fetches[id] ?? 0) + 1;
        const links = edges[id];
        if (!links) {
            throw new Error(`${id} failed`);
        }
        return { id, links };
    };
    // Set below, as each kind links to the other
    const defined: { nodes?: Graph['nodes']; pages?: Graph['pages'] } = {};
    const link = (node: Node): unknown[] => {
        propagations[node.id] = (propagations[node.id] ?? 0) + 1;
        if (propagations[node.id]! > 20) {
            // A walk that never ends would otherwise hang the test, without a chance for its timeout
            throw new Error(`${node.id} keeps propagating`);
        }
        return node.links.map(id =>
            (id.startsWith('pages-') ? defined.pages! : defined.nodes!).link(
                { id },
                { isolateErrors: isolated.includes(id) }
            )
        );
    };

    const nodes = resource({
        key: ({ id }: { id: string }) => ['node', id],
        queryFn: async ({ params: { id } }) => load(id),
    }).propagate((node): unknown[] => link(node));
    const pages = infinite({
        key: ({ id }: { id: string }) => ['pages', id],
        queryFn: async ({ params: { id } }) => load(id),
        getInitialPageParam: 0,
        getNextPageParam: () => null,
    }).propagate(({ page }): unknown[] => link(page));
    Object.assign(defined, { nodes, pages });

    return { nodes, pages, fetches, propagations };
};
