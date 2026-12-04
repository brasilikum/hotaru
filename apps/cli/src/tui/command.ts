/**
 * `hotaru tui` (SI-560): the full-screen client. The TUI itself loads only when it runs, so the
 * other commands start as fast as before.
 */
import { loadConfig, saveConfig } from '../config.ts';
import { oneOf } from '../options.ts';
import { UsageError, type Command } from '../types.ts';
import { BACKGROUNDS, THEME_CHOICES, type Background, type ThemeChoice } from './theme.ts';

export const tui: Command = {
	name: 'tui',
	summary: 'Hotaru full screen: read, star, label and chat with the agent, live',
	help: `  --theme THEME       ${THEME_CHOICES.join(', ')} (default auto: follows the terminal)
  --background BG     solid paints the night; transparent keeps the terminal's own
                      background (default solid)

  /theme and /background in the TUI change these and keep the choice.`,
	options: {
		theme: { type: 'string' },
		background: { type: 'string' }
	},
	async run(ctx) {
		if (ctx.json)
			throw new UsageError('The TUI is for people: it has no --json. Try `hotaru feed --json`.');
		if (ctx.positionals.length) throw new UsageError('`hotaru tui` takes no arguments.');
		const v = ctx.values;
		const theme =
			v.theme === undefined ? undefined : oneOf<ThemeChoice>('theme', v.theme, THEME_CHOICES);
		const background =
			v.background === undefined
				? undefined
				: oneOf<Background>('background', v.background, BACKGROUNDS);
		if (!ctx.io.stdinIsTTY || !process.stdout.isTTY) {
			throw new UsageError('The TUI needs a terminal. For pipes and scripts: `hotaru feed`.');
		}
		const [{ name, url }, client, config] = await Promise.all([
			ctx.server(),
			ctx.client(),
			ctx.config()
		]);
		// The server answers before the screen takes over, so a wrong token says so plainly.
		await client.me();
		const { runTui } = await import('./app.ts');
		let saving: Promise<void> = Promise.resolve();
		await runTui({
			client,
			// HOTARU_URL has no name of its own: the host stands in.
			server: name === 'env' ? new URL(url).host : name,
			theme: theme ?? config.tui?.theme ?? 'auto',
			background: background ?? config.tui?.background ?? 'solid',
			env: ctx.io.env,
			// One save at a time: two quick choices would race for the same temporary file.
			save: (choice) =>
				(saving = saving
					.catch(() => {})
					.then(async () => {
						const latest = await loadConfig(ctx.configPath);
						await saveConfig(ctx.configPath, { ...latest, tui: { ...latest.tui, ...choice } });
					}))
		});
	}
};
