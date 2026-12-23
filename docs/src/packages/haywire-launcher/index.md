---
description: Run a Haywire-built entry script in one line. The container is only built when the script runs, not when it's imported.
---

# haywire-launcher

<ProjectHeader />

When a [Haywire](/packages/haywire/) container builds your [entry script](/packages/entry-script/), the obvious way to get it is at the top of the file. But then importing the file, as a test does, builds every dependency and opens every connection.

`haywire-launcher` waits until the file is the one Node.js started, and only then builds your class and calls its `main()`.

```ts
// @noErrors
// bin.ts
import { launch } from 'haywire-launcher';
import { Cli } from './cli.js';
import { container } from './container.js';

export default launch(container, Cli);
```

`node bin.js` gets `Cli` from the container, with all its dependencies, and calls its `main()`. Importing `bin.js` does nothing, so tests can build their own container instead.

**[Get started →](/packages/haywire-launcher/getting-started)**

## Features

- A container that can't provide the id, or an id whose type has no `main(argv)`, is a type error.
- The script can be any class with a `main(argv)` method, not only an `EntryScript` subclass.
- `getOriginal()` returns the instance the container builds, for testing the wiring itself.

nx-lifecycle's CLI starts this way.

## Related

<ProjectRelated />
