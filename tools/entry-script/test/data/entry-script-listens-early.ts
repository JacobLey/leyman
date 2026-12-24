import { exitOnceDue } from './failures.js';

process.once('beforeExit', exitOnceDue);

export { NeverSettles as default } from './failures.js';
