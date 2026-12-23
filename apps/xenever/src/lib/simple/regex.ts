import type { Expression, Item } from '#internal/lib/derivatives.js';
import { Derivatives, symbolsOf } from '#internal/lib/derivatives.js';
import { XeneverInvalidSchemaError, XeneverUnsupportedError } from '#internal/lib/errors.js';
import { escapeCodePoint, nameChars, nameStartChars } from './names.js';

/**
 * Unicode general categories an XSD regular expression may name with `\p{...}`
 * ([XSD 1.1 Part 2 §G.4.2.4](https://www.w3.org/TR/xmlschema11-2/#cces-cat)). JavaScript knows each by the
 * same name.
 */
const categories: ReadonlySet<string> = new Set([
    'C',
    'Cc',
    'Cf',
    'Cn',
    'Co',
    'L',
    'Ll',
    'Lm',
    'Lo',
    'Lt',
    'Lu',
    'M',
    'Mc',
    'Me',
    'Mn',
    'N',
    'Nd',
    'Nl',
    'No',
    'P',
    'Pc',
    'Pd',
    'Pe',
    'Pf',
    'Pi',
    'Po',
    'Ps',
    'S',
    'Sc',
    'Sk',
    'Sm',
    'So',
    'Z',
    'Zl',
    'Zp',
    'Zs',
]);

/**
 * Characters a single-character escape may escape (`SingleCharEsc`), and the character each stands for.
 */
const singleCharEscapes: ReadonlyMap<string, string> = new Map([
    ...Array.from(String.raw`\|.-^?*+{}()[]`, char => [char, char] as const),
    ['n', '\n'],
    ['r', '\r'],
    ['t', '\t'],
]);

/**
 * Multi-character escapes (`MultiCharEsc`), as `v`-flag classes. Unlike JavaScript's, XSD's `\d` and `\w` are
 * Unicode-wide, and `\s` is only XML's four whitespace characters.
 */
const multiCharEscapes: ReadonlyMap<string, string> = new Map([
    ['s', String.raw`[\u{20}\u{9}\u{A}\u{D}]`],
    ['S', String.raw`[^\u{20}\u{9}\u{A}\u{D}]`],
    ['i', `[${nameStartChars}]`],
    ['I', `[^${nameStartChars}]`],
    ['c', `[${nameChars}]`],
    ['C', `[^${nameChars}]`],
    ['d', String.raw`\p{Nd}`],
    ['D', String.raw`\P{Nd}`],
    ['w', String.raw`[^\p{P}\p{Z}\p{C}]`],
    ['W', String.raw`[\p{P}\p{Z}\p{C}]`],
]);

/**
 * Characters that are syntax outside a character class, so not a literal (`NormalChar` excludes them).
 */
const metaCharacters: ReadonlySet<string> = new Set('.\\?*+{}()|[]');

/**
 * A character as a `v`-flag pattern literal, valid inside a class or out: letters and digits as they are,
 * everything else as a code point escape, so no character is read as syntax.
 *
 * @param char - one code point
 * @returns the pattern literal
 */
const literal = (char: string): string =>
    /^[\dA-Za-z]$/v.test(char) ? char : escapeCodePoint(char);

/**
 * How many times an atom occurs.
 */
interface Occurs {
    readonly min: number;
    readonly max: number;
}

/**
 * Quantifiers of one character.
 */
const quantifiers: ReadonlyMap<string, Occurs> = new Map([
    ['?', { min: 0, max: 1 }],
    ['*', { min: 0, max: Number.POSITIVE_INFINITY }],
    ['+', { min: 1, max: Number.POSITIVE_INFINITY }],
]);

/**
 * One character of a class.
 *
 * @param source - the class, as a `v`-flag pattern
 * @returns the expression, whose symbol is the class
 */
const oneOf = (source: string): Expression => ({ kind: 'symbol', symbol: { id: source } });

/**
 * Reads one XSD regular expression ([XSD 1.1 Part 2 §G](https://www.w3.org/TR/xmlschema11-2/#regexs)), one code
 * point at a time, into an expression whose symbols are character classes, each a `v`-flag JavaScript pattern.
 */
class PatternReader {
    readonly #chars: readonly string[];
    readonly #pattern: string;
    readonly #path: string;
    #index = 0;

    /**
     * @param pattern - XSD regular expression
     * @param path - path to the facet, for errors
     */
    public constructor(pattern: string, path: string) {
        // eslint-disable-next-line @typescript-eslint/no-misused-spread -- XSD regular expressions read code points, as spreading does
        this.#chars = [...pattern];
        this.#pattern = pattern;
        this.#path = path;
    }

    /**
     * Reads the whole expression.
     *
     * @returns the expression, which a whole value must match
     */
    public read(): Expression {
        const expression = this.#regExp();
        if (this.#index < this.#chars.length) {
            // `#regExp` stops only at the end or at an unmatched `)`.
            this.#fail('has an unmatched `)`');
        }
        return expression;
    }

    /**
     * Throws an invalid schema error about the pattern.
     *
     * @param reason - what is wrong
     * @throws {XeneverInvalidSchemaError} always
     */
    #fail(reason: string): never {
        throw new XeneverInvalidSchemaError(
            `Pattern ${JSON.stringify(this.#pattern)} ${reason} at character ${this.#index + 1}`,
            { path: this.#path }
        );
    }

    #peek(offset = 0): string | undefined {
        return this.#chars[this.#index + offset];
    }

    #next(): string {
        const char = this.#chars[this.#index];
        if (char === undefined) {
            this.#fail('ends early');
        }
        this.#index++;
        return char;
    }

    #expect(char: string): void {
        if (this.#next() === char) {
            return;
        }

        this.#index--;
        this.#fail(`expects \`${char}\``);
    }

    /**
     * `regExp ::= branch ( '|' branch )*`
     *
     * @returns a choice of the branches
     */
    #regExp(): Expression {
        const items = [this.#branch()];
        while (this.#peek() === '|') {
            this.#index++;
            items.push(this.#branch());
        }
        return { kind: 'choice', items };
    }

    /**
     * `branch ::= piece*`
     *
     * @returns the pieces in sequence
     */
    #branch(): Expression {
        const items: Expression[] = [];
        for (
            let char = this.#peek();
            char !== undefined && char !== '|' && char !== ')';
            char = this.#peek()
        ) {
            items.push(this.#piece());
        }
        return { kind: 'sequence', items };
    }

    /**
     * `piece ::= atom quantifier?`
     *
     * @returns the atom, repeated as its quantifier says
     */
    #piece(): Expression {
        const item = this.#atom();
        const char = this.#peek() ?? '';
        const occurs = quantifiers.get(char);
        if (occurs) {
            this.#index++;
            return { kind: 'repeat', item, ...occurs };
        }
        if (char === '{') {
            this.#index++;
            return { kind: 'repeat', item, ...this.#quantity() };
        }
        return item;
    }

    /**
     * `quantity ::= QuantExact | QuantExact ',' QuantExact?`, after the `{`.
     *
     * @returns how many times the atom occurs
     */
    #quantity(): Occurs {
        const digits = (): string => {
            let value = '';
            while (/^\d$/v.test(this.#peek() ?? '')) {
                value += this.#next();
            }
            return value;
        };
        const min = digits();
        if (min === '') {
            this.#fail('expects a number in a quantifier');
        }
        let max: string | null = min;
        if (this.#peek() === ',') {
            this.#index++;
            max = digits() || null;
        }
        this.#expect('}');
        if (max !== null && BigInt(max) < BigInt(min)) {
            this.#fail('has a quantifier whose maximum is below its minimum');
        }
        return { min: Number(min), max: max === null ? Number.POSITIVE_INFINITY : Number(max) };
    }

    /**
     * `atom ::= NormalChar | charClass | ( '(' regExp ')' )`
     *
     * @returns the group, or one character of the class
     */
    #atom(): Expression {
        const char = this.#next();
        switch (char) {
            case '(': {
                const inner = this.#regExp();
                this.#expect(')');
                return inner;
            }
            case '[': {
                return oneOf(this.#charClassExpression());
            }
            case '\\': {
                return oneOf(this.#escapeSequence(false).source);
            }
            case '.': {
                // Any character but a line break: unlike JavaScript's `.`, U+2028 and U+2029 match.
                return oneOf(String.raw`[^\u{A}\u{D}]`);
            }
            default: {
                if (metaCharacters.has(char)) {
                    this.#index--;
                    this.#fail(`has an unescaped \`${char}\``);
                }
                // `^` and `$` are literals: XSD patterns have no anchors.
                return oneOf(literal(char));
            }
        }
    }

    /**
     * An escape, after the `\`: a single character, a multi-character escape, or a category.
     *
     * @param isInClass - whether inside a character class (`\-` stands for `-` either way)
     * @returns the translation, and the character when it stands for exactly one
     * @throws {XeneverInvalidSchemaError} when the escape is unknown
     * @throws {XeneverUnsupportedError} when it is a block escape
     */
    #escapeSequence(isInClass: boolean): { readonly source: string; readonly char: string | null } {
        const char = this.#next();
        const single = singleCharEscapes.get(char);
        if (single !== undefined) {
            return { source: literal(single), char: single };
        }
        const multi = multiCharEscapes.get(char);
        if (multi !== undefined) {
            return { source: multi, char: null };
        }
        if (char === 'p' || char === 'P') {
            return { source: this.#category(char), char: null };
        }
        this.#index--;
        return this.#fail(
            `has an unknown escape \`\\${char}\`${isInClass ? ' in a character class' : ''}`
        );
    }

    /**
     * A category escape, after `\p` or `\P`.
     *
     * @param letter - `p`, or `P` for the complement
     * @returns the translated escape
     * @throws {XeneverInvalidSchemaError} when the category is unknown
     * @throws {XeneverUnsupportedError} when it is a block escape
     */
    #category(letter: 'P' | 'p'): string {
        this.#expect('{');
        let categoryName = '';
        while (this.#peek() !== '}') {
            categoryName += this.#next();
        }
        this.#index++;
        if (categoryName.startsWith('Is')) {
            // JavaScript has no Unicode block property to translate a block escape to.
            throw new XeneverUnsupportedError(
                `Pattern ${JSON.stringify(this.#pattern)} uses the block escape \`\\${letter}{${categoryName}}\`, which xenever doesn't support`,
                { path: this.#path }
            );
        }
        if (!categories.has(categoryName)) {
            this.#fail(`has an unknown category \`${categoryName}\``);
        }
        return `\\${letter}{${categoryName}}`;
    }

    /**
     * `charClassExpr ::= '[' charGroup ']'`, after the `[`. A subtraction (`[a-z-[aeiou]]`) translates to the
     * `v` flag's `--`.
     *
     * @returns the translated class
     */
    #charClassExpression(): string {
        const isNegated = this.#peek() === '^';
        if (isNegated) {
            this.#index++;
        }
        const parts: string[] = [];
        let subtracted: string | null = null;
        while (subtracted === null && this.#peek() !== ']') {
            if (this.#peek() === '-' && this.#peek(1) === '[' && parts.length > 0) {
                this.#index += 2;
                subtracted = this.#charClassExpression();
            } else {
                parts.push(this.#charGroupPart(parts.length === 0));
            }
        }
        if (parts.length === 0) {
            this.#fail('has an empty character class');
        }
        this.#expect(']');
        const group = `[${isNegated ? '^' : ''}${parts.join('')}]`;
        return subtracted === null ? group : `[${group}--${subtracted}]`;
    }

    /**
     * One part of a character group: a character, a range or an escape.
     *
     * @param isFirst - whether it is the group's first part, where `-` is a literal
     * @returns the translated part
     */
    #charGroupPart(isFirst: boolean): string {
        const start = this.#singleChar(isFirst);
        if (
            start.char === null ||
            this.#peek() !== '-' ||
            this.#peek(1) === ']' ||
            this.#peek(1) === '['
        ) {
            return start.source;
        }
        this.#index++;
        const end = this.#singleChar(false);
        if (end.char === null) {
            this.#fail('has a range ending in a multi-character escape');
        }
        if (end.char.codePointAt(0)! < start.char.codePointAt(0)!) {
            this.#fail('has a range whose end is before its start');
        }
        return `${start.source}-${end.source}`;
    }

    /**
     * A character in a group, or an escape there.
     *
     * @param isFirst - whether it starts the group, where `-` is a literal
     * @returns the translation, and the character when it stands for exactly one
     */
    #singleChar(isFirst: boolean): { readonly source: string; readonly char: string | null } {
        const char = this.#next();
        if (char === '\\') {
            return this.#escapeSequence(true);
        }
        if (char === '[') {
            this.#index--;
            this.#fail('has an unescaped `[` in a character class');
        }
        // A `-` may end the group before a subtraction, as in `[a-z--[b-z]]` (`a` to `z`, and `-`, but not `b`
        // to `z`).
        const isLast = this.#peek() === ']' || (this.#peek() === '-' && this.#peek(1) === '[');
        if (char === '-' && !isFirst && !isLast) {
            this.#index--;
            this.#fail('has a `-` that is neither a range nor at either end of a character class');
        }
        return { source: literal(char), char };
    }
}

/**
 * How many characters a pattern remembers the classes of.
 */
const maxItems = 1024;

/**
 * A pattern, ready to match values. Unlike a `RegExp`, which backtracks, it takes time in proportion to the length of
 * the value, whatever the pattern: the pattern is the schema's, but the value is whatever a document holds.
 */
export class PatternMatcher {
    readonly #derivatives: Derivatives;
    readonly #classes: readonly { readonly id: string; readonly regExp: RegExp }[];
    /**
     * Characters met, as the classes they are in.
     */
    readonly #items = new Map<string, Item>();

    /**
     * @param expression - matches whole values, with character classes as symbols
     */
    public constructor(expression: Expression) {
        this.#derivatives = new Derivatives(expression);
        const ids = symbolsOf(expression).map(({ id }) => id);
        this.#classes = [...new Set(ids)].map(id => ({ id, regExp: new RegExp(`^${id}$`, 'v') }));
    }

    /**
     * Whether a value matches.
     *
     * @param value - as a document has it, whitespace processed
     * @returns whether the pattern matches all of it
     */
    public matches(value: string): boolean {
        let term = this.#derivatives.start;
        // Iterates code points, which are what XSD calls characters.
        for (const char of value) {
            term = this.#derivatives.after(term, this.#item(char));
            if (this.#derivatives.isFailed(term)) {
                return false;
            }
        }
        return term.nullable;
    }

    #item(char: string): Item {
        let item = this.#items.get(char);
        if (!item) {
            const indexes = this.#classes
                .keys()
                .filter(index => this.#classes[index]!.regExp.test(char))
                .toArray();
            item = {
                key: indexes.join(' '),
                ids: new Set(indexes.map(index => this.#classes[index]!.id)),
            };
            if (this.#items.size === maxItems) {
                this.#items.clear();
            }
            this.#items.set(char, item);
        }
        return item;
    }
}

/**
 * Compiled patterns, by XSD regular expression: patterns are compiled at first use, once.
 */
const compiled = new Map<string, PatternMatcher>();

/**
 * Compiles an XSD regular expression ([XSD 1.1 Part 2 §G](https://www.w3.org/TR/xmlschema11-2/#regexs)).
 *
 * @param pattern - XSD regular expression
 * @param path - path to the facet, for errors
 * @returns the compiled pattern
 * @throws {XeneverInvalidSchemaError} when the pattern isn't a valid XSD regular expression
 * @throws {XeneverUnsupportedError} when it uses a block escape (`\p{IsBasicLatin}`)
 */
export const compilePattern = (pattern: string, path: string): PatternMatcher => {
    let matcher = compiled.get(pattern);
    if (!matcher) {
        const reader = new PatternReader(pattern, path);
        matcher = new PatternMatcher(reader.read());
        compiled.set(pattern, matcher);
    }
    return matcher;
};
