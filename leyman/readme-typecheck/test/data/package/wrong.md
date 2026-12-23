# Wrong

<!-- twoslash
declare const total: string;
-->

```ts
import { add } from 'fixture-package';

add(total, 1);
```

- Indented:

  ```ts
  import { subtract } from 'fixture-package';
  ```

<!-- twoslash
const missing: number = notDeclared;
-->

```ts
export const sum = 1;
```

<!-- twoslash
// @errors: 2345
-->

```ts
import { add } from 'fixture-package';

add(1, 2);
```

<!-- twoslash
// @errors: 2345
-->

```ts
import { add } from 'fixture-package';

add('1', 2, 3);
```

<!-- twoslash
declare const before: string;
// @filename: numbers.d.ts
declare module 'numbers' {
    export const one: Number;
    export const two: ;
}
// @filename: main.ts
-->

```ts
import { one } from 'numbers';
```

```ts
import { add, Operands } from 'fixture-package';

const operands: Operands = [1, 2];
add(...operands);
```

<!-- twoslash
// @filename: numbers.d.ts
declare module 'numbers' {
    export const two: Missing;
}
// @filename: index.ts
-->

```ts
import { two } from 'numbers';
```
