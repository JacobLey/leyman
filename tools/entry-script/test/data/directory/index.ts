import { EntryScript } from 'entry-script';

/**
 * @override
 */
export default class PrintArguments extends EntryScript {
    public static override async main(argv: string[]): Promise<void> {
        process.stdout.write(`${argv.join(' ')}\n`);
    }
}
