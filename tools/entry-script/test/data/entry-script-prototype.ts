import { EntryScriptStatic } from './tracker.js';

// Inherits the static main from its prototype, but is neither the class nor an instance of it
export default Object.create(EntryScriptStatic) as object;
