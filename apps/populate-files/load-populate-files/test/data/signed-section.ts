import type { PopulateFileParams } from 'load-populate-files';

export default {
    // Resolved against `targetDir`, a temp directory in tests.
    filePath: 'signed.ts',
    content: '// @manual-start custom\n// @manual-end custom\n',
    signed: true,
} satisfies PopulateFileParams;
