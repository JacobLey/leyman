# fixture-package

```ts
import { add } from 'fixture-package';

const sum: number = add(1, 2);
```

The reader's own names, declared in a twoslash comment:

<!-- twoslash
declare const total: number;
-->

```ts
import { add } from 'fixture-package';

add(total, 1);
```

- In a list item, indented:

  <!-- twoslash
  /// <reference types="node" />
  -->

  ```typescript
  import { add } from 'fixture-package';

  process.stdout.write(String(add(1, 2)));
  ```

A mistake, shown on purpose:

<!-- twoslash
// @errors: 2345
-->

```ts
import { add } from 'fixture-package';

add('1', 2);
```

A module the reader has, in a file of its own:

<!-- twoslash
// @filename: numbers.d.ts
declare module 'numbers' {
    export const one: number;
}
// @filename: helpers/two.ts
export const two = 2;
// @filename: index.ts
-->

```ts
import { add } from 'fixture-package';
import { one } from 'numbers';
import { two } from './helpers/two.js';

add(one, two);
```

Pseudo-code:

<!-- twoslash
// @noErrors
-->

```ts
add(...numbers);
```

Not TypeScript, so not checked:

```js
add('1', 2);
```

```sh
npm i fixture-package
```
