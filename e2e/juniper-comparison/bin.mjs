import { environmentOptions, writeReport } from './dist/report.js';

writeReport('report/juniper.json', environmentOptions());
