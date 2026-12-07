import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { args, bin, getProcessArgvBinIndex } from '#process-argv';

suite('process.argv', () => {
    test('Is normal Node', () => {
        expect(getProcessArgvBinIndex(process)).to.equal(1);
    });

    test('Is unbundled Electron', () => {
        expect(
            getProcessArgvBinIndex({
                versions: {
                    electron: '1.2.3',
                },
                defaultApp: true,
            })
        ).to.equal(1);
    });

    test('Is bundled electron', () => {
        expect(
            getProcessArgvBinIndex({
                versions: {
                    electron: '1.2.3',
                },
            })
        ).to.equal(0);
    });

    test('The script is the entry after Node, and the arguments the rest', () => {
        expect(bin).to.equal(process.argv[1]);
        expect(args).to.deep.equal(process.argv.slice(2));
    });
});
