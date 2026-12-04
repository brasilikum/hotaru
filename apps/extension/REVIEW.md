# Building the Hotaru extension from source

For reviewers on addons.mozilla.org. This sources zip holds the extension (`apps/extension`), the SDK it imports (`packages/sdk`) and the workspace's root files (`package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `.npmrc`, `.nvmrc`). The project's homepage and documentation are at [hotaru.rocks](https://hotaru.rocks).

The extension is written in TypeScript and Svelte and bundled by [WXT](https://wxt.dev) (Vite). Nothing is minified by hand, and no code is downloaded at runtime.

## Requirements

- **Node.js 26** (the version in `.nvmrc`; `.npmrc` sets `engine-strict`, so older versions refuse to install). Tested with Node 26.13.1.
- **pnpm 12.18.0** (the version in `package.json` → `packageManager`): `npm install -g pnpm@12.18.0`.
- macOS, Linux or Windows; the build needs no other tools. `pnpm install` downloads the packages pinned in `pnpm-lock.yaml` from the npm registry.

## Build

From the folder the sources zip was unpacked into:

```sh
pnpm install --frozen-lockfile
pnpm --filter @hotaru/extension zip
```

The output lands in `apps/extension/.output/`:

- `firefox-mv3/`: the unpacked Firefox extension
- `hotaru-0.1.0-firefox.zip`: the zip that was uploaded; it matches the upload byte for byte
- `hotaru-0.1.0-sources.zip`: this sources zip again

`pnpm --filter @hotaru/extension exec wxt build -b firefox` builds only `firefox-mv3/`.

## Testing it

Hotaru is a self-hosted feed reader. There is no central Hotaru service and no test account: the extension talks only to the Hotaru server whose address and API token the user enters in its settings.

Without a server, this is what it does:

- Installing opens the settings page (address, API token, Save, Test connection, and the optional feed count).
- The toolbar button (or <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>H</kbd>) opens the popup, which says "Tell the extension where your Hotaru is and give it an API token." with a **Set up** button.
- Right-clicking a link offers **Subscribe in Hotaru**, which opens the same popup in a small window.
- Nothing leaves the browser until an address and a token are saved. The only network calls are in `src/lib/api.ts`, through `packages/sdk`, to that address.

To see it work, run a Hotaru server as described in [hotaru.rocks/docs/self-hosting](https://hotaru.rocks/docs/self-hosting/) ("Trying it on your own computer" runs it on `localhost:3000`). Create an API token under Settings → API tokens with the scope "Read and follow feeds", enter the address and the token in the extension's settings and save (the browser asks for permission to reach that address), then open a public page with a feed, such as a blog, and click the toolbar button. The server doesn't fetch private network addresses, so the test page has to be public.

## `web-ext lint`

`web-ext lint` on `firefox-mv3/` reports no errors and three warnings:

- `KEY_FIREFOX_ANDROID_UNSUPPORTED_BY_MIN_VERSION`: `data_collection_permissions` needs Firefox for Android 142. The add-on is submitted for desktop Firefox only.
- `UNSAFE_VAR_ASSIGNMENT` (`innerHTML`, in `chunks/settings-*.js`): Svelte's runtime builds each component's static template from a string compiled into the bundle. No page or server content goes into `innerHTML`; the extension's own text is set with Svelte's text bindings.
- `DANGEROUS_EVAL` (`Function`, in `background.js`): zod's check whether it may compile validators. `src/entrypoints/background.ts` turns that off with `config({ jitless: true })`, so the check returns before calling `Function`.

## For maintainers

Build the zips from a clean checkout (`git status` shows nothing): the sources zip takes the files listed in `zip.includeSources` in `wxt.config.ts` from the working tree, untracked files included. Each upload needs a higher `version` in `apps/extension/package.json`.
