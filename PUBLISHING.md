# Publishing the Loqua packages

Nothing here has been published yet. Packages are version `0.1.0`, public, MIT.

## Before the first publish

1. Log in: `npm login` (use an account with 2FA; pass `--otp=<code>` to `npm publish` if prompted).
2. The `@loqua` npm scope could not be verified as available. Create it (an npm organization named
   `loqua`) or confirm you own it before anything else: `npm org ls loqua` / https://www.npmjs.com/org/create.
   Publishing `@loqua/*` fails with a 403/404 until the scope is yours. The unscoped name `loqua` is
   taken on npm, so the CLI is published as `@loqua/cli`.
3. Check out the sibling repos next to each other so the `link:` overrides resolve:
   `packages/core`, `packages/react`, `packages/node`, `packages/cli`, ... (see the `loqua` monorepo).

## Order

Dependents must be published after the packages they depend on, because their `^0.1.0` ranges
resolve from the registry:

1. `@loqua/core` (no Loqua dependencies)
2. `@loqua/react`, `@loqua/node` (depend on core; any order)
3. Everything else (`@loqua/cli`, `@loqua/vue`, `@loqua/react-native`, `@loqua/tanstack-start`,
   `@loqua/sanity`, `@loqua/storyblok`, `@loqua/google-drive`; the Python package goes to PyPI separately).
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
`npm i @loqua/core @loqua/react react react-dom`.

Tag the release afterwards: `git tag v0.1.0 && git push origin v0.1.0`.
