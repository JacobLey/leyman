# e2e-configs-standalone

Checks that @leyman/configs works the way its README sets it up, with the tools alone and no Nx.

Inside this repository, [`@leyman/nx-plugin`](../../leyman/nx-plugin) runs the tools with options of its own (`--check-coverage`, `--strip-leading-paths`), so a config can depend on them without any test of the package noticing. A package outside it has only the config and the commands in [`@leyman/configs`' README](../../leyman/configs/README.md).

This package runs those commands in a temporary package: c8 with `c8rc.json`, passed directly and extended from a `.c8rc.json`, must fail below 100% coverage; Mocha with `mocharc.js` must fail the runs that Mocha alone passes without testing anything; and the SWC command with the README's `tsconfig.json` must write the JavaScript and declarations side by side, with TypeScript 7 and with the 6.0 floor.

It is not published, and has no source of its own, only tests.
