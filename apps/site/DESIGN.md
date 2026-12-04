# hotaru.rocks design

Derived from the shipped site (SI-573, comp C "Night walk"). Colors, type scale, radii and spacing are the app's own tokens from `apps/web/src/lib/styles/tokens.css` (see `apps/web/DESIGN.md`). This file covers what the site adds in `src/styles/site.css`.

## Concept

Scrolling is Hotaru's walk through one night. Each feature is a stop his lantern lights, from dusk at 19:40 to dawn at 05:10. The page has no hero-plus-card-grid.

## Themes

- **Night (default).** Indigo sky (`--sky-1` #1a2453 to `--sky-2` #070a15, back to `--sky-4` #232c63 at dawn), ink #e8eaf1.
  - The painted night path (`public/backgrounds/night-path-*.webp`) runs along the bottom of the first screen.
  - Fireflies on one canvas.
- **Day.** A pale sky (#dbe7f5 to #eef2f8), two greens of grass, white butterflies, and the painted dawn grassland (`dawn-grassland-*.webp`).
  - The night clock is hidden.
- The theme choice is stored as `hotaru-site-theme` and shared with Starlight's `starlight-theme`.

## Color roles

- **Lime firefly (`--firefly` #d8f26a):** the one light. It is reserved for Signal, the primary action and focus. Never decoration.
- **Lantern amber (`--lantern` #f2b65e; #8a5200 by day):** Hype, and the warm glow on the horizon.
- **Lines:** `--line` and `--line-strong`. Panels are `--glass`.

## Type

- **Display: Dela Gothic One** (`--display`), Latin subset only. Used for stop headlines at display scale, tight leading.
- **Body: Onest Variable** (`--font-sans`).
- **Mono: JetBrains Mono Variable** (`--font-mono`). Used for hours, the clock, scores and commands.

## Layout

- **Stops:** two columns (copy and mock panel), alternating sides, stacked under 900px.
  - `--gutter` is clamp(16px, 4vw, 48px).
  - From 1180px, `--rail-space` (112px) makes room for the hour rail.
- **The path:** a dotted SVG line from the hero to the dawn, drawn behind the stops.
- **Hour rail (desktop):** fixed on the left. The current stop is lime, and its label shows on hover or focus. On phones, a clock chip at the bottom left replaces it, at night only.
- **Mock panels:** use the app's stream-card language (source line, title, Signal/Facts/Hype bars).

## Art

- **Poses:** 19 transparent WebP files in `public/poses/`, at about 2× display size, swappable by file name.
  - Figures sit at panel corners (`fig-left`, `fig-right`, `fig-top`, `fig-bottom`), or inline under the copy (`figure inline`).
  - Under 900px they become blocks, and the inline figures are hidden.
- **Scenery:** 16:9 paintings cropped to their middle band with `object-fit: cover`, with a fade at the top into the page sky. Without the files, CSS hills, clouds and butterflies are drawn instead.
- **Provenance:** every raster has a `.json` provenance sidecar.

## Motion

- **Scroll-driven, inside `prefers-reduced-motion: no-preference` and `@supports (animation-timeline: scroll())`:**
  - the sky turns from dusk to night to dawn;
  - each stop brightens as the lantern reaches it;
  - Hotaru bobs.
- **Fireflies:** 24 to 140 depending on the viewport area, device pixel ratio capped at 1.5, one pre-rendered sprite. They pause on hidden tabs and are off by day.
- **Reduced motion:** every stop is lit and still, the fireflies are one still frame, and there is no smooth scrolling.
