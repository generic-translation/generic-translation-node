# Publishing the Generic Translation packages

Nothing here has been published yet. Packages are version `0.1.0`, public, MIT.

## Before the first publish

1. Log in: `npm login` (use an account with 2FA; pass `--otp=<code>` to `npm publish` if prompted).
2. The `@generic-translation` npm scope could not be verified as available. Create it (an npm organization named
   `generic-translation`) or confirm you own it before anything else: `npm org ls generic-translation` / https://www.npmjs.com/org/create.
   Publishing `@generic-translation/*` fails with a 403/404 until the scope is yours. The unscoped name `generic-translation` is
   taken on npm, so the CLI is published as `@generic-translation/cli`.
3. Check out the sibling repos next to each other so the `link:` overrides resolve:
   `packages/core`, `packages/react`, `packages/node`, `packages/cli`, ... (see the `generic-translation` monorepo).

## Order

Dependents must be published after the packages they depend on, because their `^0.1.0` ranges
resolve from the registry:

1. `@generic-translation/core` (no Generic Translation dependencies)
2. `@generic-translation/react`, `@generic-translation/node` (depend on core; any order)
3. Everything else (`@generic-translation/cli`, `@generic-translation/vue`, `@generic-translation/react-native`, `@generic-translation/tanstack-start`,
   `@generic-translation/sanity`, `@generic-translation/storyblok`, `@generic-translation/google-drive`; the Python package goes to PyPI separately).
   Publish after the packages they depend on.

## Per package

```sh
cd packages/node
pnpm install --frozen-lockfile
pnpm build && pnpm test && pnpm typecheck
pnpm pack                          # inspect the tarball contents
npm publish --dry-run --ignore-scripts   # confirm the file list
pnpm publish --access public       # runs prepublishOnly (build + test); or: npm publish
```

`pnpm publish` rewrites nothing special here: the dependency in `package.json` is already the real
range `^0.1.0`; the `link:../core` override lives only in `pnpm-workspace.yaml`, which is not packed.

After core is on the registry, verify the published pair works in a scratch project:
`npm i @generic-translation/core @generic-translation/react react react-dom`.

Tag the release afterwards: `git tag v0.1.0 && git push origin v0.1.0`.
