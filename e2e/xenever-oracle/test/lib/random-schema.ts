import { Random } from '@leyman/seeded-random';

/**
 * A simple type, and text to write where it is declared.
 */
interface SimpleType {
    readonly name: string;
    /**
     * Lexical forms, of which some are not valid.
     */
    readonly samples: readonly string[];
    /**
     * A valid form, to declare as a default or fixed value, `null` where the type may have none.
     */
    readonly value: string | null;
    /**
     * Whether it is a list or a union, which another list may not have as items.
     */
    readonly composite: boolean;
}

interface AttributeUse {
    readonly name: string;
    readonly type: SimpleType;
    readonly use: 'default' | 'fixed' | 'optional' | 'required';
}

interface ComplexType {
    readonly name: string | null;
    readonly attributes: readonly AttributeUse[];
    /**
     * Its simple content, its child elements, or `null` when it is empty.
     */
    readonly content: Group | SimpleType | null;
    readonly mixed: boolean;
    /**
     * The type it extends, adding a group after the base's.
     */
    readonly base: ComplexType | null;
}

interface Occurs {
    readonly min: number;
    readonly max: number;
}

interface ElementParticle extends Occurs {
    readonly kind: 'element';
    readonly name: string;
    readonly type: ComplexType | SimpleType;
    readonly option: 'default' | 'fixed' | 'nillable' | null;
    /**
     * Whether it is a reference to a global element.
     */
    readonly isReference: boolean;
}

interface WildcardParticle extends Occurs {
    readonly kind: 'any';
    readonly processContents: 'lax' | 'skip';
}

interface Group extends Occurs {
    readonly kind: 'all' | 'choice' | 'sequence';
    readonly particles: readonly Particle[];
}

type Particle = ElementParticle | Group | WildcardParticle;

/**
 * A schema of one namespace-less file, and documents for its element `root`: some valid, and some almost.
 */
export interface RandomCase {
    readonly schema: string;
    readonly documents: readonly string[];
}

/**
 * Built-in types, each with a valid value first and then other forms, of which some are not valid.
 *
 * What libxml2 is known to get wrong is left out, as every document would then disagree on it: an exponent without
 * digits (`1e`), `--02-30`, times of 24:00:00, `%` in an `xs:anyURI`, and dates and times of which some have a
 * timezone and some don't, where a facet compares them.
 */
const builtins: Readonly<Record<string, readonly string[]>> = {
    'xs:string': ['a', '', ' a ', 'a  b', 'é😀', 'x\ty'],
    'xs:normalizedString': ['a', 'a  b', ' a', 'a\nb'],
    'xs:token': ['A', 'a b', '  a  b ', 'B'],
    'xs:int': ['5', '-1', '+5', '007', '2147483647', '2147483648', ' 3 ', '1.0', ''],
    'xs:integer': ['0', '-0', '+12', '9007199254740993', '1e3', '- 1'],
    'xs:decimal': ['1.5', '0', '-.5', '1.', '+01.50', '.', '1.00', '99.999', '-0.0', '1e1'],
    'xs:boolean': ['true', 'false', '0', '1', 'TRUE', ' 1'],
    'xs:double': ['1', '1e3', 'INF', '-INF', '.5', '-0', '+1.5E-3', 'inf', '0x1'],
    'xs:date': ['2020-02-29', '2021-02-29', '2020-1-1', '-0044-03-15', '12020-01-01'],
    'xs:dateTime': ['2020-01-01T00:00:00', '2020-01-01T23:59:59.999', '2020-01-01T25:00:00'],
    'xs:time': ['12:00:00', '23:59:60', '12:00:00.5', '12:00'],
    'xs:gYear': ['2020', '20', '-0001', '02020'],
    'xs:gYearMonth': ['2020-02', '2020-13'],
    'xs:duration': ['P1Y', 'P1M2DT3H', 'PT0.5S', 'P', 'PT', '-P1D', 'P1.5D', 'P1DT'],
    'xs:hexBinary': ['0A', '0a', '0', '', 'fF00'],
    'xs:base64Binary': ['QUJD', 'QUI=', 'QUI', 'QQ==', '', 'Q U J D'],
    'xs:QName': ['a', 'xs:a', 'nope:a', 'a:b:c', ''],
    'xs:NCName': ['a', 'a:b', '_x', '1a', 'é'],
    'xs:NMTOKEN': ['1a', 'a b', 'a:b', ''],
    'xs:Name': ['a:b', '1', '_'],
    'xs:language': ['en', 'en-US', 'toolonglang', 'e1'],
    'xs:unsignedByte': ['255', '256', '-0', '-1'],
    'xs:positiveInteger': ['1', '0', '+1'],
    'xs:unsignedLong': ['5', '18446744073709551615', '18446744073709551616'],
};

/**
 * Text as XML writes it, in an element or an attribute.
 *
 * @param text - any text of XML characters
 * @returns the text with its delimiters, and the whitespace an attribute would lose, as references
 */
const escapeXml = (text: string): string =>
    text.replaceAll(/[\t\n"\u{26}<]/gv, char => `&#${char.codePointAt(0)!};`);

/**
 * How often a particle occurs, as attributes.
 *
 * @param occurs - the particle
 * @param occurs.min - the fewest times
 * @param occurs.max - the most times, or `Infinity`
 * @returns the attributes that aren't the default
 */
const printOccurs = ({ min, max }: Occurs): string =>
    (min === 1 ? '' : ` minOccurs="${min}"`) +
    (max === 1 ? '' : ` maxOccurs="${max === Infinity ? 'unbounded' : max}"`);

/**
 * Whether a type is complex.
 *
 * @param type - a type
 * @returns whether it may have attributes and child elements
 */
const isComplex = (type: ComplexType | SimpleType): type is ComplexType => 'attributes' in type;

/**
 * Whether the content of a complex type is a group of child elements.
 *
 * @param content - of a complex type
 * @returns whether it is a group
 */
const isGroup = (content: ComplexType['content']): content is Group =>
    content !== null && 'particles' in content;

const printAttribute = ({ name, type, use }: AttributeUse): string => {
    const options = {
        default: ` default="${escapeXml(type.value ?? '')}"`,
        fixed: ` fixed="${escapeXml(type.value ?? '')}"`,
        optional: '',
        required: ' use="required"',
    };
    return `<xs:attribute name="${name}" type="${type.name}"${options[use]}/>`;
};

/**
 * The parts of a schema that hold each other.
 */
const print = {
    particle: (particle: Particle): string => {
        const occurs = printOccurs(particle);
        if (particle.kind === 'element') {
            return particle.isReference
                ? `<xs:element ref="${particle.name}"${occurs}/>`
                : print.element(particle);
        }
        if (particle.kind === 'any') {
            return `<xs:any namespace="##other" processContents="${particle.processContents}"${occurs}/>`;
        }
        const particles = particle.particles.map(each => print.particle(each)).join('');
        return `<xs:${particle.kind}${occurs}>${particles}</xs:${particle.kind}>`;
    },
    element: (element: ElementParticle): string => {
        const { name, type, option } = element;
        const value = isComplex(type) ? '' : escapeXml(type.value ?? '');
        const options = {
            default: ` default="${value}"`,
            fixed: ` fixed="${value}"`,
            nillable: ' nillable="true"',
        };
        const start = `<xs:element name="${name}"${option === null ? '' : options[option]}${printOccurs(element)}`;
        return isComplex(type) && type.name === null
            ? `${start}>${print.complexType(type)}</xs:element>`
            : `${start} type="${type.name!}"/>`;
    },
    complexType: ({ name, attributes, content, mixed, base }: ComplexType): string => {
        const named = name === null ? '' : ` name="${name}"`;
        const start = `<xs:complexType${named}${mixed ? ' mixed="true"' : ''}>`;
        const uses = attributes.map(attribute => printAttribute(attribute)).join('');
        const group = isGroup(content) ? print.particle(content) : '';
        if (base) {
            return `${start}<xs:complexContent><xs:extension base="${base.name!}">${group}</xs:extension></xs:complexContent></xs:complexType>`;
        }
        return content === null || isGroup(content)
            ? `${start}${group}${uses}</xs:complexType>`
            : `${start}<xs:simpleContent><xs:extension base="${content.name}">${uses}</xs:extension></xs:simpleContent></xs:complexType>`;
    },
};

/**
 * Facets a restriction of a built-in type may have, each with values that leave the type some of its own.
 *
 * @param type - a built-in type
 * @returns names and values
 */
const facetsOf = ({ name }: SimpleType): readonly (readonly [string, readonly string[]])[] => {
    if (
        ['xs:string', 'xs:normalizedString', 'xs:token', 'xs:NCName', 'xs:NMTOKEN'].includes(name)
    ) {
        return [
            ['minLength', ['0', '1', '2']],
            ['maxLength', ['2', '3', '5']],
            [
                'pattern',
                ['[a-zA-Z ]*', 'a.*', String.raw`\S+`, '[^b]*', String.raw`[\i-[:]][\c-[:]]*`],
            ],
        ];
    }
    if (['xs:int', 'xs:integer', 'xs:decimal', 'xs:double'].includes(name)) {
        return [
            ['minInclusive', ['-1', '0', '1']],
            ['maxExclusive', ['5', '12', '100']],
        ];
    }
    if (['xs:date', 'xs:dateTime', 'xs:time', 'xs:gYear', 'xs:gYearMonth'].includes(name)) {
        return [['minInclusive', [builtins[name]![0]!]]];
    }
    return [];
};

/**
 * Makes one schema.
 */
class SchemaMaker {
    readonly #random: Random;
    readonly #simpleTypes: SimpleType[] = Object.entries(builtins).map(([name, samples]) => ({
        name,
        samples,
        value: samples[0]!,
        composite: false,
    }));
    readonly #complexTypes: ComplexType[] = [];
    readonly #globals: ElementParticle[] = [];
    readonly #declarations: string[] = [];
    #names = 0;

    /**
     * Types that extend another, which an `xsi:type` may name where the other is declared.
     */
    public readonly derived = new Map<ComplexType, ComplexType>();
    /**
     * Elements that may stand for another, by its name.
     */
    public readonly substitutes = new Map<string, ElementParticle>();
    public readonly root: ComplexType;

    /**
     * @param random - decides what is in it
     */
    public constructor(random: Random) {
        this.#random = random;
        for (let index = 0; index < 4; index++) {
            this.#declareSimpleType(`S${index}`);
        }
        for (let index = 0; index < 2; index++) {
            const element = { ...this.#element(1, false), min: 1, max: 1 };
            this.#declarations.push(print.element(element));
            this.#globals.push({ ...element, isReference: true });
        }
        this.#declareSubstitution();
        for (let index = 0; index < 2; index++) {
            this.#declareComplexType({ ...this.#complexType(1), name: `C${index}` });
        }
        this.#declareExtension(this.#complexTypes[0]!);
        this.root = { ...this.#complexType(2), content: this.#group(2, true) };
    }

    /**
     * The XSD.
     *
     * @returns its text
     */
    public print(): string {
        return `<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema">${this.#declarations.join('')}<xs:element name="root">${print.complexType(this.root)}</xs:element></xs:schema>`;
    }

    #declareSimpleType(name: string): void {
        const random = this.#random;
        const items = this.#simpleTypes.filter(type => !type.composite);
        const start = `<xs:simpleType name="${name}">`;
        const kind = random.below(10);
        let type: SimpleType;
        if (kind < 6) {
            const base = random.pick(items);
            const facets = facetsOf(base).filter(() => random.chance(50));
            type = {
                name,
                samples: base.samples,
                value: facets.length === 0 ? base.value : null,
                composite: false,
            };
            const printed = facets.map(
                ([facet, values]) => `<xs:${facet} value="${escapeXml(random.pick(values))}"/>`
            );
            this.#declarations.push(
                `${start}<xs:restriction base="${base.name}">${printed.join('')}</xs:restriction></xs:simpleType>`
            );
        } else if (kind < 8) {
            const item = random.pick(items);
            const samples = [
                '',
                ...item.samples,
                `${item.samples[0]!} ${random.pick(item.samples)}`,
            ];
            type = { name, samples, value: null, composite: true };
            this.#declarations.push(`${start}<xs:list itemType="${item.name}"/></xs:simpleType>`);
        } else {
            const members = [random.pick(items), random.pick(items)];
            const samples = members.flatMap(member => member.samples);
            type = { name, samples, value: null, composite: true };
            this.#declarations.push(
                `${start}<xs:union memberTypes="${members.map(member => member.name).join(' ')}"/></xs:simpleType>`
            );
        }
        this.#simpleTypes.push(type);
    }

    #declareComplexType(type: ComplexType): void {
        this.#declarations.push(print.complexType(type));
        this.#complexTypes.push(type);
    }

    #declareExtension(base: ComplexType): void {
        const { content } = base;
        if (!isGroup(content) || content.kind === 'all') {
            return;
        }
        const added: Group = { ...this.#group(0, false), kind: 'sequence' };
        this.#declarations.push(print.complexType({ ...base, name: 'D', base, content: added }));
        this.derived.set(base, {
            ...base,
            name: 'D',
            content: { kind: 'sequence', min: 1, max: 1, particles: [content, added] },
        });
    }

    #declareSubstitution(): void {
        const type = this.#random.pick(this.#simpleTypes.filter(each => !each.composite));
        const head: ElementParticle = {
            kind: 'element',
            name: 'head',
            min: 1,
            max: 1,
            option: null,
            isReference: true,
            type,
        };
        this.#declarations.push(
            `<xs:element name="head" type="${type.name}"/><xs:element name="member" type="${type.name}" substitutionGroup="head"/>`
        );
        this.#globals.push(head);
        this.substitutes.set('head', { ...head, name: 'member' });
    }

    #occurs(): Occurs {
        return this.#random.pick([
            { min: 1, max: 1 },
            { min: 0, max: 1 },
            { min: 0, max: Infinity },
            { min: 1, max: Infinity },
            { min: 2, max: 3 },
            { min: 0, max: 2 },
        ]);
    }

    #element(depth: number, canRefer: boolean): ElementParticle {
        const random = this.#random;
        if (canRefer && this.#globals.length > 0 && random.chance(10)) {
            return { ...random.pick(this.#globals), ...this.#occurs() };
        }
        this.#names += 1;
        const element = {
            kind: 'element',
            name: `e${this.#names}`,
            ...this.#occurs(),
            isReference: false,
        } as const;
        if (depth === 0 || random.chance(50)) {
            const type = random.pick(this.#simpleTypes);
            const options =
                type.value === null
                    ? (['nillable'] as const)
                    : (['default', 'fixed', 'nillable'] as const);
            return { ...element, type, option: random.chance(50) ? random.pick(options) : null };
        }
        const type =
            this.#complexTypes.length > 0 && random.chance(30)
                ? random.pick(this.#complexTypes)
                : this.#complexType(depth - 1);
        return { ...element, type, option: null };
    }

    #group(depth: number, isContent: boolean): Group {
        const random = this.#random;
        const kind =
            isContent && random.chance(15)
                ? 'all'
                : random.pick(['choice', 'sequence', 'sequence'] as const);
        const particles = random.several(1, 4, (): Particle => {
            if (kind === 'all') {
                // Xenever doesn't support a reference to the head of a substitution group here.
                return { ...this.#element(depth, false), min: random.below(2), max: 1 };
            }
            return depth > 0 && random.chance(20)
                ? this.#group(depth - 1, false)
                : this.#element(depth, isContent);
        });
        // A global element twice in a content model could match a child in two ways, which XSD doesn't allow.
        const references = new Set<string>();
        const distinct = particles.filter(particle => {
            if (particle.kind !== 'element' || !particle.isReference) {
                return true;
            }
            const isNew = !references.has(particle.name);
            references.add(particle.name);
            return isNew;
        });
        const wildcard: WildcardParticle = {
            kind: 'any',
            processContents: random.pick(['lax', 'skip']),
            min: 0,
            // No more, as libxml2 then lets the repeated element before it come after it too.
            max: 1,
        };
        return {
            kind,
            ...(kind === 'all' || isContent ? { min: 1, max: 1 } : this.#occurs()),
            particles:
                kind === 'sequence' && isContent && random.chance(15)
                    ? [...distinct, wildcard]
                    : distinct,
        };
    }

    #complexType(depth: number): ComplexType {
        const random = this.#random;
        const attributes = random.several(0, 3, (index): AttributeUse => {
            const type = random.pick(this.#simpleTypes);
            const uses =
                type.value === null
                    ? (['optional', 'required'] as const)
                    : (['default', 'fixed', 'optional', 'required'] as const);
            return { type, name: `a${index}`, use: random.pick(uses) };
        });
        const kind = random.below(10);
        if (kind === 0) {
            return { attributes, name: null, content: null, mixed: false, base: null };
        }
        return kind < 3
            ? {
                  attributes,
                  name: null,
                  content: random.pick(this.#simpleTypes),
                  mixed: false,
                  base: null,
              }
            : {
                  attributes,
                  name: null,
                  content: this.#group(depth, true),
                  mixed: random.chance(20),
                  base: null,
              };
    }
}

/**
 * Deepest elements are nested before only what must occur does.
 */
const maxDepth = 4;

/**
 * Makes documents of a schema, which follow it but for a mistake now and then.
 */
class DocumentMaker {
    readonly #random: Random;
    readonly #schema: SchemaMaker;

    /**
     * @param random - decides what is in them
     * @param schema - what they follow
     */
    public constructor(random: Random, schema: SchemaMaker) {
        this.#random = random;
        this.#schema = schema;
    }

    /**
     * Makes one.
     *
     * @returns its text
     */
    public make(): string {
        return this.#complex(
            'root',
            this.#schema.root,
            ' xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"',
            0
        );
    }

    /**
     * Whether to make a mistake here.
     *
     * @returns whether to
     */
    #errs(): boolean {
        return this.#random.chance(3);
    }

    /**
     * Text for a simple type: mostly valid.
     *
     * @param type - what the text is for
     * @returns one of its samples
     */
    #text({ samples }: SimpleType): string {
        return this.#random.chance(70) ? samples[0]! : this.#random.pick(samples);
    }

    #complex(name: string, type: ComplexType, start: string, depth: number): string {
        const random = this.#random;
        const attributes = type.attributes
            .filter(({ use }) => (use === 'required' ? !this.#errs() : random.chance(50)))
            .map(attribute => ` ${attribute.name}="${escapeXml(this.#text(attribute.type))}"`);
        if (this.#errs()) {
            attributes.push(' unknown="1"');
        }
        let content = '';
        if (isGroup(type.content)) {
            content = this.#group(type.content, type.mixed, depth);
        } else if (type.content) {
            content = escapeXml(this.#text(type.content));
        }
        return `<${name}${start}${attributes.join('')}>${content}</${name}>`;
    }

    #element(particle: ElementParticle, depth: number): string {
        const random = this.#random;
        const substitute = this.#schema.substitutes.get(particle.name);
        const { name, type, option } = substitute && random.chance(40) ? substitute : particle;
        if (option === 'nillable' && random.chance(30)) {
            return `<${name} xsi:nil="${random.pick(['true', '1', 'false'])}"/>`;
        }
        if (!isComplex(type)) {
            let text = this.#text(type);
            if (option === 'fixed') {
                // No other form of the value, as libxml2 compares the fixed value of an element as text.
                text = random.pick([type.value!, type.value!, 'other']);
            }
            if (option !== null && random.chance(20)) {
                text = '';
            }
            return `<${name}>${escapeXml(text)}</${name}>`;
        }
        const derived = this.#schema.derived.get(type);
        return derived && random.chance(30)
            ? this.#complex(name, derived, ` xsi:type="${derived.name!}"`, depth)
            : this.#complex(name, type, '', depth);
    }

    /**
     * How often to write a particle.
     *
     * @param occurs - the particle
     * @param occurs.min - the fewest it may occur
     * @param occurs.max - the most
     * @param depth - of the elements around it
     * @returns a count, now and then one too many or too few
     */
    #count({ min, max }: Occurs, depth: number): number {
        const most = depth > maxDepth ? min : Math.min(max, min + 2);
        const count = min + this.#random.below(most - min + 1);
        return Math.max(count + (this.#errs() ? this.#random.pick([-1, 1]) : 0), 0);
    }

    #group(group: Group, isMixed: boolean, depth: number): string {
        const random = this.#random;
        let text = '';
        for (let count = this.#count(group, depth); count > 0; count--) {
            let { particles } = group;
            if (group.kind === 'choice') {
                particles = [random.pick(particles)];
            } else if (group.kind === 'all' || this.#errs()) {
                particles = random.shuffle(particles);
            }
            for (const particle of particles) {
                text += isMixed && random.chance(30) ? 'text' : '';
                if (particle.kind === 'element' || particle.kind === 'any') {
                    for (let left = this.#count(particle, depth); left > 0; left--) {
                        text +=
                            particle.kind === 'any'
                                ? random.pick([
                                      '<o:x xmlns:o="urn:o" q="1">t<o:y/></o:x>',
                                      '<head>1</head>',
                                  ])
                                : this.#element(particle, depth + 1);
                    }
                } else {
                    text += this.#group(particle, isMixed, depth);
                }
            }
        }
        return (
            text + (random.chance(10) ? random.pick(['\n', '<!-- c -->', '<?pi x?>', 'text']) : '')
        );
    }
}

/**
 * Makes a schema and documents for it.
 *
 * @param seed - decides everything in them
 * @param documentCount - how many documents to make
 * @returns the schema and its documents, the same for a seed every time
 */
export const randomCase = (seed: number, documentCount: number): RandomCase => {
    const random = new Random(seed);
    const schema = new SchemaMaker(random);
    const documents = new DocumentMaker(random, schema);
    return {
        schema: schema.print(),
        documents: Array.from({ length: documentCount }, () => documents.make()),
    };
};
