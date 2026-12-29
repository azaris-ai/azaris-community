# lazy-val (Azaris Community replacement)

electron-updater and the electron-builder tools require `lazy-val`. The
published `lazy-val@1.0.5` declares MIT in its package.json but ships no
license text, and its repository (github.com/develar/lazy-val) has none either,
so the desktop notices could not include one.

This package replaces it through `overrides` in `apps/desktop/package.json`.
It was written by Azaris from the upstream README's API description:

```ts
class Lazy<T> {
  constructor(creator: () => Promise<T>)
  readonly hasValue: boolean
  value: Promise<T>
}
```

It contains no upstream code and is covered by the Azaris Community license in
`LICENSE` (a copy of the repository root license).

`lazy-val-1.0.5-azaris.1.tgz` beside this folder is `npm pack` of this folder;
npm installs that tarball so the package is a real copy in node_modules (and in
app.asar), not a symlink. `test/lazy-val.test.cjs` checks the tarball matches
these files. After editing a file here, bump the version and repack:

    cd apps/desktop/vendor && npm pack ./lazy-val
    # then update the override path and run: npm install
