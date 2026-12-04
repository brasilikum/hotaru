# hotaru.rocks

The public website: the night walk one-pager at `/`, the docs at `/docs`, the changelog at `/changelog`, and the privacy policy at `/privacy`, which both extension stores link to. Change its date when its text changes. Static output, built with Astro and Starlight.

```sh
pnpm --filter @hotaru/site dev      # http://localhost:4321
pnpm --filter @hotaru/site build    # static files in apps/site/dist
pnpm --filter @hotaru/site check    # types
```

Deploy `apps/site/dist` to any static host. The changelog page is built from the repository's [`CHANGELOG.md`](../../CHANGELOG.md) (Keep a Changelog format), so it needs no git history; the build fails when the file is missing or has no release with entries. Versions without entries, such as an empty `Unreleased`, are left out, and a version links to its GitHub release once it has a date.

## Docker and Coolify

[`Dockerfile`](Dockerfile) builds the site and serves `dist` with Caddy on port 80. The build context is the repository root, and [`Dockerfile.dockerignore`](Dockerfile.dockerignore) limits it to what the build reads: the root manifests, `CHANGELOG.md`, `docs/`, the app's `tokens.css` and `apps/site`. Caddy ([`docker/Caddyfile`](docker/Caddyfile)) serves the Astro `404.html` for missing pages, precompressed brotli and gzip files, a year of cache for the hashed files in `/_astro/`, revalidation for everything else, and security headers. The Content-Security-Policy allows the Umami host from `PUBLIC_UMAMI_SRC` and nothing else from outside.

```sh
docker build -f apps/site/Dockerfile \
  --build-arg PUBLIC_UMAMI_SRC=https://umami.example.com/script.js \
  --build-arg PUBLIC_UMAMI_WEBSITE_ID=<id> -t hotaru-site .
docker run --rm -p 8080:80 hotaru-site   # http://localhost:8080
```

The image holds no `.git`; the changelog page reads `CHANGELOG.md`, which the build context includes.

In Coolify, create an application from the repository with these settings:

| Field                 | Value                                                                                          |
| --------------------- | ---------------------------------------------------------------------------------------------- |
| Build Pack            | Dockerfile                                                                                     |
| Base Directory        | `/`                                                                                            |
| Dockerfile Location   | `/apps/site/Dockerfile`                                                                        |
| Ports Exposes         | `80`                                                                                           |
| Domains               | `https://hotaru.rocks,https://www.hotaru.rocks`                                                |
| Direction             | Redirect to non-www (under the domains)                                                        |
| Environment variables | `PUBLIC_UMAMI_SRC`, `PUBLIC_UMAMI_WEBSITE_ID`, both available at build time ("Build Variable") |

Leave both variables out (or empty) and the site has no analytics. A change to them needs a new deploy, since they end up in the static HTML. The container has a health check (`wget` on `/`), so Coolify's own health check can stay off.

## Links

Every outside link lives in [`src/lib/links.mjs`](src/lib/links.mjs): the GitHub repository (a placeholder until the repo is public, SI-565), the Chrome and Firefox store listings (placeholders until SI-571), and the author's website. The site never links to a particular Hotaru installation.

## Analytics

The site can count visits and clicks with [Umami](https://umami.is). It is off unless the build sets both variables, so forks and local builds report nowhere:

| Variable                  | Value                                                                 |
| ------------------------- | --------------------------------------------------------------------- |
| `PUBLIC_UMAMI_SRC`        | the tracker script, for example `https://umami.example.com/script.js` |
| `PUBLIC_UMAMI_WEBSITE_ID` | the website ID from your Umami dashboard                              |

```sh
PUBLIC_UMAMI_SRC=https://umami.example.com/script.js PUBLIC_UMAMI_WEBSITE_ID=<id> pnpm --filter @hotaru/site build
```

The values are read at build time and end up in the static HTML of every page, including `/docs` (through a Starlight `Head` override) and `/changelog`. Set them in the hosting's build settings, not in the repository.

Umami sets no cookies and stores no personal data, so the site needs no consent banner.

Clicks are Umami events, set with `data-umami-event` attributes in the markup. Each event has a `location` property (`hero`, `paths`, `dawn`, `nav`, `menu`, `footer`, `changelog`, `privacy`), so the same link in different places can be told apart:

- `host-your-own`, `github`, `browser-extension`, `chrome-extension`, `firefox-addon`: the call-to-action buttons.
- `walk`, `docs`, `changelog`, `privacy`, `github`, `author-site`: the header, phone menu and footer links.
- `github`, `security-report`: the contact links on the privacy page.
- `theme-toggle`, with `to` set to `day` or `night`.
- `github-releases`, `github-release`: the GitHub links on the changelog.
- `outbound-link`, with the `url`: any other link to another site, such as the links in the docs.

To track a new link, add `data-umami-event="<kebab-case-name>"` and `data-umami-event-location="<place>"` to it.

## Look

Colors, type scale, radii and spacing are the app's own tokens, imported from `apps/web/src/lib/styles/tokens.css`. Night is the default; the sun and moon button switches to the day grassland, and the choice is shared with the docs.

The page is a walk through one night, from 19:40 to 05:10. Each section is a stop on the path. With motion allowed and scroll-driven animations supported, the sky turns from dusk to night to dawn as you scroll, each stop is lit by the lantern as it comes into view, and fireflies fly over the night version (one canvas, paused when the tab is hidden). With `prefers-reduced-motion`, everything is lit and still, and the fireflies are a single still frame.

## Poses and scenery

Hotaru's poses are files in [`public/poses/`](public/poses/), transparent WebP, cropped to their alpha bounds at about twice their display size. To replace one, drop in a new file with the same name; any size works, as the page keeps the aspect ratio. Each raster has a `.json` sidecar that records where it came from.

| File                      | Pose                                 | Used at                   |
| ------------------------- | ------------------------------------ | ------------------------- |
| `pose-walk.webp`          | walking with the lantern             | dusk (first screen)       |
| `pose-fly-reach.webp`     | leaping after a firefly              | the stream                |
| `pose-checks.webp`        | marking the lantern                  | kinds of light (Checks)   |
| `pose-fail-glasses.webp`  | tripping, glasses and lantern flying | hype                      |
| `pose-for-you.webp`       | fireflies lining up                  | for you                   |
| `pose-swarm.webp`         | one firefly becomes a swarm          | a story grows             |
| `pose-crossroads.webp`    | at the signpost                      | many paths                |
| `pose-release.webp`       | sending fireflies on                 | many paths (integrations) |
| `pose-sleep.webp`         | asleep next to the lantern           | rest                      |
| `pose-cheer.webp`         | jumping for joy                      | dawn                      |
| `pose-stand.webp`         | standing, smiling                    | not used yet              |
| `pose-wave.webp`          | waving, lantern raised               | not used yet              |
| `pose-fly-fireflies.webp` | floating with fireflies on strings   | not used yet              |
| `pose-fail-confused.webp` | scratching his head, “?”             | not used yet              |
| `pose-sit.webp`           | sitting beside the lantern           | not used yet              |
| `pose-doze.webp`          | dozing on his feet                   | not used yet              |
| `pose-hug-lantern.webp`   | sitting, hugging the lantern         | not used yet              |
| `pose-fail-smoke.webp`    | the lantern smokes                   | not used yet              |
| `pose-fail-dark.webp`     | the lantern is dark                  | not used yet              |

All poses come from the owner's transparent sheets (walking, resting, flying, fails, plus five single poses), split and cropped to their alpha bounds. The four `pose-fail-*` files are cropped from the transparent fails sheet.

The painted backgrounds are in [`public/backgrounds/`](public/backgrounds/): `night-path-1280.webp` and `night-path-2560.webp` for night, `dawn-grassland-1280.webp` and `dawn-grassland-2560.webp` for day. They are 16:9 art cropped to the wide middle band. The page shows them along the bottom of the first screen and only renders them when the files exist; without them, CSS draws hills, clouds and butterflies. The social card is `public/og.jpg` (1200×630).

### Making new art

Generate one pose per file. Attach an existing pose as the reference image every time, and turn on a real transparent background (alpha channel) in the tool's output settings. Asking for transparency in the prompt text produces a painted checkerboard instead. Start every prompt with:

> Same character and style as the reference image: a small, cheerful old Japanese man with round black glasses, a big white moustache, wild white hair, a dark navy kimono with thin glowing yellow-green trim, a brown sash and dark sandals, carrying a paper lantern with a firefly emblem that glows warm yellow. Hand-painted anime storybook illustration, soft watercolour shading, clean outlines, warm light from the lantern. Full body, centred, one pose only, nothing else in the frame, no text, no shadow on the ground.

Then add the pose, for example "Pose: _standing at a crossroads signpost with five small wooden arrows (left blank, no letters), lantern raised, pointing down one path._" If the tool has no alpha output, ask for a plain flat `#FF00FF` background and remove that colour afterwards.

Backgrounds are opaque, wide, and have no characters and no text. Keep the path and the horizon in the middle band, because the page crops to it:

- Night: rolling hills and a dirt path, reeds in indigo silhouettes, a starry navy sky fading to dusk blue, a few fireflies.
- Day: the same composition in the early morning, with a pale hazy sky, two fresh greens and white butterflies.

Export at 2560 and 1280 wide. Record each file's origin or prompt in its `.json` sidecar.

## Docs

`/docs` is built from the repository's `docs/` folder, unchanged, by a custom content loader ([`src/lib/docs-loader.ts`](src/lib/docs-loader.ts), [`src/lib/docs-source.mjs`](src/lib/docs-source.mjs)):

- The title is the file's first `# ` heading, which is removed from the body.
- Links to other docs become site links; links to docs that are not published, and into the code, become GitHub links.
- Every page is published. The sidebar groups are in `docs-source.mjs`.

To keep your own host names out of a build, set `SITE_PRIVATE_PATTERN` to a case-insensitive regular expression (for example `my-host\.example|my-vps`). The build then fails and names every doc and changelog entry that matches. It is off when the variable is unset, so the repository holds no personal value.
