import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

export const execFileAsync = promisify(execFile);

/**
 * Run a formatter on `input` passed through stdin.
 *
 * @param command - formatter executable
 * @param args - formatter arguments
 * @param options - what to run it on
 * @param options.input - text to format
 * @param options.cwd - directory to run the formatter in
 * @returns formatted text, printed to stdout
 */
export const execWithInput = async (
    command: string,
    args: readonly string[],
    { input, cwd }: { readonly input: string; readonly cwd: string }
): Promise<string> => {
    // Formatted output is as large as the input, which may be larger than the default buffer
    const output = execFileAsync(command, args, { cwd, maxBuffer: Number.POSITIVE_INFINITY });
    output.child.stdin!.end(input);
    const { stdout } = await output;
    return stdout;
};
