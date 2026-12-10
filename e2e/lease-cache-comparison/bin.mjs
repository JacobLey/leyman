import { environmentOptions, writeReport } from './dist/report.js';

writeReport('report/lease-cache.json', environmentOptions());
