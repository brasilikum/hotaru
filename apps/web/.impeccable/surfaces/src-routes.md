---
version: 1
slug: 'src-routes'
primary_target: 'src/routes'
related_targets: ['src/lib/components']
---

# App shell and design foundation

Scope: the authenticated app shell, the public auth pages, the base components and tokens every later screen (stream, agent panel, source management) builds on. Mode: Operate.

Audience and job: the owner reading ~1,000 sources; iPad on the couch in the evening (touch), desktop triage (keyboard), phone occasionally. Task: move between stream, sources and settings without friction; read in dim light.

Constraints: dark-first, user-pinned ("mostly dark so images look nice; light mode later"). A touch of Grave of the Fireflies as atmosphere only: no characters, scenes or film assets. Moving firefly dots and a bit of glow, user-pinned. Room for the agent panel on the left (SI-547).

## Direction contract

THESIS: The app is a summer night field at dusk; fireflies rise where the signal is. Refuses the grey three-pane reader with a blue accent.

OWN-WORLD: Night-indigo ground (never pure black), a dusk band along the top edge fading from late blue into night with a reed silhouette, slow drifting firefly dots inside the band only. One yellow-green firefly light, reserved for Signal, primary action and focus; lantern amber for warnings, ember for danger. Flat surfaces separated by tone and hairlines, no cards on cards. Images untinted.

STORY: The reader opens Hotaru at night, sees a calm dark page where only the important things glow, moves between areas with one tap or key (1 Stream, 2 Sources, 3 Settings, ? for the list), and reads without anything competing. Healthy states stay quiet; the current page is marked by ink and fill, never by light.

FIRST VIEWPORT: Dusk band across the top, 72px on desktop and 64px on iPad (56px on phones, to keep vertical room for reading), with the mark (glowing dot, "hotaru", 蛍); fireflies drift in it and nowhere else. The page title stays the h1 at the top of the content column, not in the band: one title per page for screen readers, and long titles never crowd the band at iPad widths. Navigation rail left on iPad/desktop, bottom tab bar on phone. Content column right, 72ch max for prose. Agent slot reserved between rail and content.

FORM: Hotaru-gari (firefly viewing over rice paddies at dusk), my rank 1 of 7, picked by the user over the roll; seed: none (pinned: the user chose "Hotaru-gari" by name on the decision page).

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance

## Day theme (SI-569)

The same world at another hour, chosen by the user from three mocked palettes (Tanbo, Aizome, Sumi) and three creatures: Tanbo with small butterflies. Theme follows the device, with System / Day / Night in Appearance, per device. Night stays exactly as it was.

DAY: a pale summer sky with a sun haze (no rays) instead of dusk, grass in two greens instead of page-colored reeds, small white butterflies with indigo edges instead of fireflies, band only and never on the mark. Cool, indigo-washed ground (never cream or grey), white cards, night indigo as ink. The lime still fills (primary, knobs, the dot); rice green (`--firefly-line`) draws text, rings, focus and bars. Glows become a crisp 1px green edge; the few floating lights get a small neutral lift.

## Unresolved

- How the agent panel collapses on narrow widths (SI-547).
