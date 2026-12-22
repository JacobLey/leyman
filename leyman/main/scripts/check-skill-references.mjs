// Checks that the skills of this workspace only name things that exist, so a renamed target or a moved script fails
// here rather than leaving a skill telling agents to run something that fails.
//
//   node check-skill-references.mjs [--no-nx-targets | --only-nx-targets]
//
// A skill is a `SKILL.md` in a `skills/<name>/` directory that Git would commit. Git lists a symlinked skill as the
// link, so each is read once, from its source. A repository skill is one in an `.agents/skills/<name>/` directory (the
// root's, or a package's own); any other is shipped by its package (`<package>/skills/<name>/`), and is read where the
// package is installed, so only its frontmatter and links are checked, and its links must stay inside the package.
// Each `SKILL.md`, and every other `.md` in its directory, is checked for:
//
// - frontmatter the skills table can't read, or a `name` other than the directory's (see `readSkillFrontmatter`);
// - a relative Markdown link, outside code, to something that doesn't exist, resolved from the file's directory, or to
//   an anchor of a Markdown file that none of its headings has;
// - in a repository skill, a path in inline code that doesn't exist, or that nothing matches when it holds a glob or
//   placeholder (see `pathIn`);
// - in a repository skill, `nx run <project>:<target>` naming a project or target that doesn't exist, and
//   `nx run-many` or `nx affected` naming a target no project has, anywhere in the file, code blocks included. A
//   placeholder project (`<project>`) still needs some project to have the target.
//
// It would rather miss a broken reference than report a sound one, so anything that might not mean this repository
// is skipped. A path exists if Git would commit it, or a symlink that Git would commit leads to it; a path in code that
// Git ignores (`node_modules`, `.env`) can't be checked from the source, so it is skipped too. What Git would commit
// and ignore is decided by the `.gitignore` files alone, so a user's own excludes don't change the result.
//
// The Nx commands need the project graph, read with this package's `nx`, so the workspace installed; the rest needs
// only Node.js and a Git checkout. CI runs the two apart: `--no-nx-targets` from the checkout, before anything is
// installed, and `--only-nx-targets` on the installed workspace, which has no `.git`, so it finds the repository
// skills in `.agents/skills` directories on disk instead. Without the graph, the project of an `nx run` is still looked
// up among the names in the `project.json` files, but not its target, which a plugin may infer. Each prints what it
// left out. Without a root `.agents`
// directory (the source the CI tests run in leaves it out) it checks nothing and says so; with one, the frontmatter,
// link and path checks fail outside a Git checkout.

import { execFileSync } from 'node:child_process';
import {
    existsSync,
    globSync,
    lstatSync,
    mkdtempSync,
    readFileSync,
    realpathSync,
    rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { readSkillFrontmatter } from './skill-frontmatter.mjs';

const workspaceRoot = path.resolve(import.meta.dirname, '../../..');
const nxBin = path.join(import.meta.dirname, '../node_modules/.bin/nx');
// The project graph with every target's options runs to megabytes
const maxGraphBytes = 1_073_741_824;

// Runs Git, failing with what to do when it can't run here. Exit code 1 is an answer (`check-ignore`: not ignored)
const git = args => {
    try {
        // eslint-disable-next-line sonarjs/no-os-command-from-path -- the checkout's own Git, in a script run by hand or CI
        return execFileSync('git', args, { cwd: workspaceRoot, encoding: 'utf8', stdio: 'pipe' });
    } catch (error) {
        if (error.status === 1) {
            throw error;
        }
        throw new Error(
            `git ${args.join(' ')} failed, and the frontmatter, link and path checks list skills with Git: run them in a checkout\n${error.stderr ?? error.message}`,
            { cause: error }
        );
    }
};

/**
 * Lists what Git would commit, by the `.gitignore` files alone, like `visible-files.mjs` (which this can't import, as
 * CI runs it before installing): neither `.git/info/exclude` nor a global excludes file, which hold one user's rules,
 * and not a tracked file that a `.gitignore` matches, which Dagger's source leaves out too.
 *
 * @returns the files, from the root, and whether a `.gitignore` matches a path, which may not exist
 */
const gitFiles = () => {
    const list = args =>
        git(['ls-files', '--exclude-per-directory=.gitignore', '-z', ...args])
            .split('\0')
            .filter(file => file !== '');
    const ignoredTracked = new Set(list(['--cached', '--ignored']));
    const files = list(['--cached', '--others']).filter(
        file => !ignoredTracked.has(file) && existsSync(path.join(workspaceRoot, file))
    );
    // `check-ignore` always reads the repository's `info/exclude`, so it asks an empty repository with no template
    // about this work tree, and with no global excludes file
    const emptyRepository = mkdtempSync(path.join(tmpdir(), 'check-skill-references-'));
    process.on('exit', () => rmSync(emptyRepository, { force: true, recursive: true }));
    git(['init', '--quiet', '--template=', emptyRepository]);
    const isIgnored = relative => {
        try {
            git([
                `--git-dir=${path.join(emptyRepository, '.git')}`,
                `--work-tree=${workspaceRoot}`,
                '-c',
                'core.excludesFile=',
                'check-ignore',
                '--quiet',
                '--no-index',
                '--',
                relative,
            ]);
            return true;
        } catch (error) {
            if (error.status === 1) {
                return false;
            }
            throw error;
        }
    };
    return { files, isIgnored };
};

// Every directory holding one of the files, without a trailing slash
const listDirectories = files => {
    const directories = new Set();
    for (const file of files) {
        for (let dir = path.posix.dirname(file); dir !== '.'; dir = path.posix.dirname(dir)) {
            directories.add(dir);
        }
    }
    return directories;
};

const isRepositorySkill = file => /(?:^|\/)\.agents\/skills\/[^\/]+\//v.test(file);

// The package a shipped skill belongs to: the directory holding its `skills` directory
const packageOf = file => /^(?<root>.*?)\/?skills\/[^\/]+\/[^\/]+$/v.exec(file)?.groups.root ?? '';

/**
 * Each project's targets, with their configurations, from Nx's project graph.
 *
 * @returns the configurations of each target, by target, by project
 */
const readProjects = () => {
    const { graph } = JSON.parse(
        execFileSync(nxBin, ['graph', '--file=stdout'], {
            cwd: workspaceRoot,
            encoding: 'utf8',
            maxBuffer: maxGraphBytes,
        })
    );
    return new Map(
        Object.values(graph.nodes).map(({ data, name }) => [
            name,
            new Map(
                Object.entries(data.targets ?? {}).map(([target, { configurations }]) => [
                    target,
                    new Set(Object.keys(configurations ?? {})),
                ])
            ),
        ])
    );
};

// The `name` in a JSON file, if there is such a file and it has one
const readName = file =>
    existsSync(path.join(workspaceRoot, file))
        ? JSON.parse(readFileSync(path.join(workspaceRoot, file), 'utf8')).name
        : undefined;

/**
 * Every project by the name its `project.json` gives it, or the `package.json` beside it, without its targets.
 *
 * @param files - what Git would commit
 * @returns `null`, for unknown targets, by project
 */
const declaredProjects = files =>
    new Map(
        files
            .filter(file => path.posix.basename(file) === 'project.json')
            .map(file => [
                readName(file) ??
                    readName(path.posix.join(path.posix.dirname(file), 'package.json')) ??
                    path.posix.basename(path.posix.dirname(file)),
                null,
            ])
    );

const checkFrontmatter = (file, text) => {
    try {
        const { name } = readSkillFrontmatter(file, text);
        const directory = path.posix.basename(path.posix.dirname(file));
        // The Agent Skills specification requires it: https://agentskills.io/specification
        return name === directory
            ? []
            : [`${file}: frontmatter name is ${name}, not its directory's ${directory}`];
    } catch (error) {
        return [error.message];
    }
};

/**
 * Splits a Markdown file into lines, each marked whether it is inside a fenced code block.
 *
 * @param text - the file
 * @returns each line, with its number
 */
const markdownLines = text => {
    let fence = null;
    return text.split(/\r?\n/v).map((line, index) => {
        const marker = /^\s*(?<run>`{3,}|~{3,})/v.exec(line)?.groups.run;
        const isFence =
            marker !== undefined &&
            (fence === null || (marker[0] === fence[0] && marker.length >= fence.length));
        const isInCode = fence !== null || isFence;
        if (isFence) {
            fence = fence === null ? marker : null;
        }
        return { inCode: isInCode, number: index + 1, line };
    });
};

// Inline code spans on a line (a run of backticks up to the next run of the same length), with the text after each
const inlineCode = line =>
    line
        .matchAll(/(?<!`)(?<ticks>`+)(?!`)(?<code>.+?)(?<!`)\k<ticks>(?!`)/gv)
        .map(({ 0: span, groups, index }) => ({
            after: line.slice(index + span.length),
            code: /^ .* $/v.test(groups.code) ? groups.code.slice(1, -1) : groups.code,
        }))
        .toArray();

const withoutInlineCode = line =>
    line.replaceAll(/(?<!`)(?<ticks>`+)(?!`).+?(?<!`)\k<ticks>(?!`)/gv, '');

const withoutTrailingPunctuation = text => {
    let end = text.length;
    while (end > 0 && ',.:;'.includes(text[end - 1])) {
        end--;
    }
    return text.slice(0, end);
};

// A glob or placeholder: `*`, `<name>`, `{a,b}`
const isPattern = token => /[*<>\{\}]/v.test(token);

const escapeRegex = text => text.replaceAll(/[$\(\)+.\/?\[\\\]^\|]/gv, String.raw`\$&`);

// Matches a path with globs and placeholders against every path Git would commit
const patternRegex = pattern =>
    new RegExp(
        `^${pattern
            .split(/(?<token>\*\*|\*|<[^<>]*>|\{[^\{\}]*\})/v)
            .map(part => {
                if (part === '**') {
                    return '.*';
                }
                if (part === '*' || part.startsWith('<')) {
                    return String.raw`[^\/]*`;
                }
                if (part.startsWith('{')) {
                    const options = part.slice(1, -1).split(',');
                    return `(?:${options.map(option => escapeRegex(option)).join('|')})`;
                }
                return escapeRegex(part);
            })
            .join('')}$`,
        'v'
    );

// What follows inline code to say it isn't a path from the root, such as a Git tag. Rendered Markdown hides it
const notAPath = '<!-- not a path -->';

/**
 * The repository path inline code names, if any. Only these are taken as paths, so that a package name
 * (`@leyman/configs/x`), a lint rule (`unicorn/no-thenable`), a URL, a path inside a package (`src/`), a branch or a
 * file in another repository is never mistaken for one:
 *
 * - a token without spaces, or the script of `node <script>`, or the first word of a command, without a trailing
 *   line number (`:12`, `:12-20`) or punctuation;
 * - containing a `/`, so a bare `package.json` (whose?) is skipped;
 * - not starting with `./` or `../`, which in code is an import or a path inside a package, not from the skill;
 * - not followed by `<!-- not a path -->`, which a skill writes after something shaped like a path that isn't one
 *   (a Git tag, or a file another tool makes);
 * - read from the root, and only when its first directory is one at the root of the repository (`createResolver`
 *   checks that). `{workspaceRoot}/` is the root too.
 *
 * Anything with `://`, `#`, `=`, `~`, `$`, a quote, a comma or a parenthesis is skipped.
 *
 * @param code - the text of an inline code span
 * @param after - the text after it on its line
 * @returns the path, or `null`
 */
const pathIn = (code, after) => {
    const words = code.trim().split(/\s+/v);
    const word = ['node', 'sh', 'bash'].includes(words[0]) ? words[1] : words[0];
    const candidate = word && withoutTrailingPunctuation(word.replace(/:\d+(?:-\d+)?$/v, ''));
    const isPath =
        candidate?.includes('/') &&
        !candidate.startsWith('./') &&
        !candidate.startsWith('../') &&
        !/:\/\/|["#$'\(\),;=`~]|\{projectRoot\}/v.test(candidate) &&
        !after.startsWith(notAPath);
    return isPath ? candidate.replace(/^\{workspaceRoot\}\//v, '') : null;
};

/**
 * Builds the check of a path from a skill.
 *
 * @param git - what Git would commit (`gitFiles`)
 * @param git.files - every file Git would commit
 * @param git.isIgnored - whether a `.gitignore` matches a path
 * @returns the check, which takes the skill file (from the root), the path (a link, from the file's directory, or a
 * path in code, from the root) and its kind, `link` or `code`, and returns the problem or `null`. A path in code is
 * skipped unless its first directory is at the root, or when Git ignores it, as what is ignored can't be checked from
 * source; a link to an ignored path is broken in a clone, and one from a shipped skill must stay in its package
 */
const createResolver = ({ files, isIgnored }) => {
    const directories = listDirectories(files);
    const fileSet = new Set(files);
    const topLevel = new Set(directories.values().filter(dir => !dir.includes('/')));
    const known = [...fileSet, ...directories];

    const isCommitted = (relative, { directory }) =>
        directories.has(relative) || (!directory && fileSet.has(relative));

    // Committed, or reached through a committed symlink (a linked skill)
    const isPresent = (relative, options) => {
        if (isCommitted(relative, options)) {
            return true;
        }
        const absolute = path.join(workspaceRoot, relative);
        if (!existsSync(absolute)) {
            return false;
        }
        const real = path.relative(realpathSync(workspaceRoot), realpathSync(absolute));
        return !real.startsWith('..') && isCommitted(real.split(path.sep).join('/'), options);
    };

    return (file, target, kind) => {
        if (kind === 'code' && !topLevel.has(target.split('/', 1)[0])) {
            return null;
        }
        const joined = path.posix.normalize(
            kind === 'link' ? path.posix.join(path.posix.dirname(file), target) : target
        );
        if (joined === '..' || joined.startsWith('../')) {
            return `${target} is outside the repository`;
        }
        const relative = joined.replace(/\/$/v, '');
        const packageRoot = packageOf(file);
        if (
            kind === 'link' &&
            packageRoot !== '' &&
            relative !== packageRoot &&
            !isRepositorySkill(file) &&
            !relative.startsWith(`${packageRoot}/`)
        ) {
            return `${target} leaves ${packageRoot}, so it breaks where the package is installed`;
        }
        if (relative === '.' || relative === '') {
            return null;
        }
        if (isPattern(relative)) {
            const regex = patternRegex(relative);
            return known.some(candidate => regex.test(candidate))
                ? null
                : `${target} matches nothing`;
        }
        if (isPresent(relative, { directory: target.endsWith('/') })) {
            return null;
        }
        if (isIgnored(relative)) {
            return kind === 'link' ? `${target} is ignored by Git` : null;
        }
        return `${target} doesn't exist`;
    };
};

const decodeLink = target => {
    try {
        return { target: decodeURI(target) };
    } catch {
        return { problem: `link ${target} has a \`%\` that isn't percent-encoding` };
    }
};

// Markdown links and reference definitions on a line outside code, with no scheme, so relative to the file: each with
// its anchor, if any, and an empty target for a link to an anchor of the file itself
const linksIn = line => {
    const text = withoutInlineCode(line);
    const definition = /^ {0,3}\[[^\]]+\]:\s+(?<target>\S+)/v.exec(text)?.groups.target;
    return [
        ...text
            .matchAll(/\]\((?<target><[^<>]*>|[^\s\)]+)(?:\s+"[^"]*")?\)/gv)
            .map(({ groups }) => groups.target),
        ...(definition === undefined ? [] : [definition]),
    ]
        .map(target => target.replace(/^<(?<url>.*)>$/v, '$<url>'))
        .filter(target => target !== '' && !/^(?:[a-z][\w+\-.]*:|\/)/iv.test(target))
        .map(target => {
            const { anchor = '', path: linked } =
                /^(?<path>[^#?]*)(?:\?[^#]*)?(?:#(?<anchor>.*))?$/v.exec(target).groups;
            return { ...decodeLink(linked), anchor };
        });
};

// A heading's text without the optional closing run of `#`, which needs a space before it
const withoutClosingHashes = heading => {
    let end = heading.length;
    while (end > 0 && heading[end - 1] === '#') {
        end -= 1;
    }
    const kept = heading.slice(0, end);
    return end === heading.length || (kept !== '' && kept.trimEnd() === kept)
        ? heading
        : kept.trimEnd();
};

/**
 * The anchors GitHub gives a Markdown file's headings: the text, lowercased, without punctuation and with spaces as
 * hyphens, and `-1`, `-2` and so on after a repeat, as github-slugger does
 * (https://github.com/Flet/github-slugger/blob/v2.0.0/index.js). The heading's inline Markdown is read as its text.
 *
 * @param text - the file
 * @returns each heading's anchor
 */
const headingAnchors = text => {
    const counts = new Map();
    return new Set(
        markdownLines(text)
            .filter(({ inCode }) => !inCode)
            .map(({ line }) => /^ {0,3}#{1,6}[\t ](?<heading>.*)$/v.exec(line)?.groups.heading)
            .filter(heading => heading !== undefined)
            .map(heading => withoutClosingHashes(heading.trim()))
            .map(heading => {
                const slug = heading
                    .replaceAll(/\[(?<text>[^\[\]]*)\]\([^\(\)]*\)/gv, '$<text>')
                    .replaceAll(/<[^<>]*>/gv, '')
                    .toLowerCase()
                    .replaceAll(/[^\p{L}\p{M}\p{N}\p{Pc} \-]/gv, '')
                    .replaceAll(' ', '-');
                const count = counts.get(slug) ?? 0;
                counts.set(slug, count + 1);
                return count === 0 ? slug : `${slug}-${count}`;
            })
    );
};

const anchorsByFile = new Map();

// The problem with a link's anchor into a Markdown file that exists, if any
const anchorProblem = (file, target, anchor) => {
    const linked = path.posix.normalize(path.posix.join(path.posix.dirname(file), target));
    if (anchor === '' || !linked.endsWith('.md')) {
        return null;
    }
    if (!anchorsByFile.has(linked)) {
        const text = readFileSync(path.join(workspaceRoot, linked), 'utf8');
        anchorsByFile.set(linked, headingAnchors(text));
    }
    return anchorsByFile.get(linked).has(anchor)
        ? null
        : `link ${target}#${anchor} matches no heading's anchor in ${linked}`;
};

const isPlaceholder = name => /[$*<>\{\}]/v.test(name);

// A target's name may hold a colon itself (`check:lint`), so try every split into target and configuration
const hasTarget = (targets, rest) =>
    rest.some((_, index) => {
        const target = rest.slice(0, index + 1).join(':');
        const configuration = rest.slice(index + 1).join(':');
        return (
            targets.has(target) && (configuration === '' || targets.get(target).has(configuration))
        );
    });

// The problem with `nx run <spec>`, if any that can be told: without the graph, `allTargets` and a project's targets are
// `null`
const runProblem = (spec, projects, allTargets) => {
    const [project, ...rest] = spec.split(':');
    const target = rest.join(':');
    if (rest.length === 0 || isPlaceholder(target)) {
        return null;
    }
    if (isPlaceholder(project)) {
        if (allTargets === null) {
            return null;
        }
        const isKnown = allTargets
            .values()
            .some(name => name === target || target.startsWith(`${name}:`));
        return isKnown ? null : `no project has a target ${target}`;
    }
    const targets = projects.get(project);
    if (targets === undefined) {
        return `no project ${project}`;
    }
    return targets === null || hasTarget(targets, rest)
        ? null
        : `${project} has no target ${target}`;
};

/**
 * The problems with the Nx commands on a line. Flags may come before the project (`nx run --verbose <spec>`).
 *
 * @param line - a line of a skill
 * @param graph - each project's targets and their configurations, and every target of any project, each `null` when
 * only the projects' names are known
 * @returns the problems, without the file and line
 */
const nxProblems = (line, { allTargets, projects }) => [
    ...line
        .matchAll(/\bnx run(?:\s+-[\w\-]+(?:=[^\s`]*)?)*\s+(?<spec>[^\s"'\)`]+)/gv)
        .map(({ groups }) => withoutTrailingPunctuation(groups.spec))
        .map(spec => ({ problem: runProblem(spec, projects, allTargets), spec }))
        .filter(({ problem }) => problem !== null)
        .map(({ problem, spec }) => `\`nx run ${spec}\`: ${problem}`),
    ...line
        .matchAll(
            /\bnx (?:affected|run-many)\b[^#`\|]*?(?:--targets?|-t)[ =](?<names>[^\s"'\)`]+)/gv
        )
        .flatMap(({ groups }) => withoutTrailingPunctuation(groups.names).split(','))
        .filter(target => allTargets !== null && !isPlaceholder(target) && !allTargets.has(target))
        .map(target => `\`-t ${target}\`: no project has a target ${target}`),
];

const skillFiles = files =>
    files
        .filter(file => /(?:^|\/)skills\/[^\/]+\/SKILL\.md$/v.test(file))
        .flatMap(skill => {
            const directory = path.posix.dirname(skill);
            return [
                skill,
                ...files.filter(
                    file =>
                        file !== skill && file.startsWith(`${directory}/`) && file.endsWith('.md')
                ),
            ];
        });

const lineProblems = ({ file, line, resolve }) => [
    ...linksIn(line).flatMap(({ anchor, problem, target }) => {
        const found =
            problem ??
            (target === '' ? null : resolve(file, target, 'link')) ??
            anchorProblem(file, target === '' ? path.posix.basename(file) : target, anchor);
        return found === null ? [] : [found.startsWith('link ') ? found : `link ${found}`];
    }),
    ...(isRepositorySkill(file)
        ? inlineCode(line).flatMap(({ after, code }) => {
              const target = pathIn(code, after);
              const found = target === null ? null : resolve(file, target, 'code');
              return found === null ? [] : `\`${code}\`: ${found}`;
          })
        : []),
];

const readGraph = () => {
    const projects = readProjects();
    return { allTargets: new Set(projects.values().flatMap(targets => targets.keys())), projects };
};

/**
 * The problems with the skills.
 *
 * @param options - what to check
 * @param options.git - what Git would commit (`gitFiles`), for the frontmatter, link and path checks; `null` leaves
 * them out, and the repository skills are found in `.agents/skills` directories on disk
 * @param options.graph - the project graph, or only its projects' names, for the Nx commands
 * @returns each problem, with its file and line
 */
const failures = ({ git: committed, graph }) => {
    const resolve = committed === null ? null : createResolver(committed);
    const skills =
        committed === null
            ? globSync('**/.agents/skills/*/**/*.md', {
                  cwd: workspaceRoot,
                  exclude: entry => path.basename(entry) === 'node_modules',
              }).filter(file => {
                  const skill = /^.*?\.agents\/skills\/[^\/]+/v.exec(file)[0];
                  return !lstatSync(path.join(workspaceRoot, skill)).isSymbolicLink();
              })
            : skillFiles(committed.files);
    const problems = [];
    for (const file of skills) {
        const text = readFileSync(path.join(workspaceRoot, file), 'utf8');
        if (resolve !== null && path.posix.basename(file) === 'SKILL.md') {
            problems.push(...checkFrontmatter(file, text));
        }
        for (const { inCode, line, number } of markdownLines(text)) {
            problems.push(
                ...[
                    ...(isRepositorySkill(file) ? nxProblems(line, graph) : []),
                    ...(resolve === null || inCode ? [] : lineProblems({ file, line, resolve })),
                ].map(problem => `${file}:${number}: ${problem}`)
            );
        }
    }
    return problems;
};

const main = () => {
    const { values } = parseArgs({
        options: {
            'no-nx-targets': { default: false, type: 'boolean' },
            'only-nx-targets': { default: false, type: 'boolean' },
        },
    });
    if (values['no-nx-targets'] && values['only-nx-targets']) {
        throw new Error('Pass --no-nx-targets or --only-nx-targets, not both');
    }
    // The source Dagger tests leaves out the repository's skills (`New` in `dagger/main.go`), as `check-skills` does
    if (!existsSync(path.join(workspaceRoot, '.agents'))) {
        console.log('Skipped: no .agents directory, so no repository skills to check');
        return;
    }
    const committed = values['only-nx-targets'] ? null : gitFiles();
    const found = failures({
        git: committed,
        graph: values['no-nx-targets']
            ? { allTargets: null, projects: declaredProjects(committed.files) }
            : readGraph(),
    });
    if (values['no-nx-targets']) {
        console.log("Skipped the Nx commands' targets (--no-nx-targets)");
    }
    if (values['only-nx-targets']) {
        console.log('Skipped the frontmatter, links and paths (--only-nx-targets)');
    }
    if (found.length === 0) {
        return;
    }

    console.error(found.join('\n'));
    process.exitCode = 1;
};

main();
