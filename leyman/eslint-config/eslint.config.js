// eslint-disable-next-line import-x/no-self-package-import -- Lints the package with its build, as a consumer gets it
import configGenerator from '@leyman/eslint-config';
import packageJson from './package.json' with { type: 'json' };

// An ESLint config only runs on Node.js
export default configGenerator({ configUrl: import.meta.url, node: true, packageJson });
