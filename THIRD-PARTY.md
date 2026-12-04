# Third-party notices

Hotaru's own code is licensed under the [GNU AGPL 3.0 or later](LICENSE). It uses and ships software by others under their own licenses. Every npm dependency carries its license in its package; `pnpm licenses list` lists them all. Almost all are MIT, Apache 2.0, ISC or BSD. The ones below need a notice, or are copied into this repository.

## In the Docker image and the web app

| Component                                                                               | License                   | Notes                                                                                                            |
| --------------------------------------------------------------------------------------- | ------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| [libvips](https://github.com/libvips/libvips), through `sharp` (`@img/sharp-libvips-*`) | LGPL 3.0 or later         | Shipped as a prebuilt, dynamically linked library in the image. Its source: <https://github.com/libvips/libvips> |
| [Onest](https://github.com/simpals/onest) font, through `@fontsource-variable/onest`    | SIL Open Font License 1.1 | Bundled into the web app. Copyright 2021 The Onest Project Authors                                               |
| [Litestream](https://github.com/benbjohnson/litestream)                                 | Apache 2.0                | The `litestream` binary in the image, for backups                                                                |
| [Node.js](https://nodejs.org) and Debian (`node:26-bookworm-slim`)                      | MIT and various           | The image's base                                                                                                 |

Build tools that don't end up in the image or the app, such as `lightningcss` (MPL 2.0), are left out here.

## Optional containers

The screenshot browser (`compose.screenshots.yaml`) runs Microsoft's Playwright image (Apache 2.0, with Chromium under its own licenses). Caddy (`compose.caddy.yaml`) is Apache 2.0. Both are pulled as images, not shipped with Hotaru.

## Copied into this repository

The jev reference commands in `spikes/jev-bench/commands/reference/`, and the same-story questions derived from them in `packages/core/src/pipeline/stages/dedupe.ts`, come from [disler/pi-durable-news-agent](https://github.com/disler/pi-durable-news-agent):

```
MIT License

Copyright (c) 2026 IndyDevDan

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
