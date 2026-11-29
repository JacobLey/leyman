import type { PopulateFileParams } from 'load-populate-files';

/**
 * A function returning the files, where the files themselves belong.
 *
 * @returns the files to populate
 */
const functionExport = (): PopulateFileParams[] => [{ filePath: 'a.json', content: {} }];

export default functionExport;
