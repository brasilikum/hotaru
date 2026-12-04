/**
 * `hotaru tui`: Hotaru in a full-screen terminal UI (SI-560), on pi-tui and the SDK like every
 * other client. The dusk band on top, the stream (or search results) under it, a status line and
 * the prompt at the bottom; Enter opens an item in the reader in the stream's place, and `a` (or
 * anything typed that isn't a command) the agent chat. The list and the reader take the keys; `/`
 * or Tab moves to the prompt for slash commands, Esc moves back.
 */
import {
	Editor,
	getTerminalColorMode,
	matchesKey,
	ProcessTerminal,
	ScrollView,
	TuiAltScreen,
	VStack,
	type Component,
	type Terminal
} from '@earendil-works/pi-tui';
import {
	applyItemPatch,
	HotaruApiError,
	mergeStreamPage,
	reduceItemsEvent,
	toggleLabel,
	type HotaruClient,
	type ItemLabel,
	type ChatResponse,
	type ItemPatchRequest,
	type StreamItem
} from '@hotaru/sdk';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { writeSync } from 'node:fs';
import type { TuiConfig } from '../config.ts';
import { plural, safe } from '../format.ts';
import {
	Header,
	Panel,
	StatusLine,
	StreamList,
	type Status,
	type StreamState
} from './components.ts';
import {
	ApprovalPanel,
	ChatView,
	MAX_QUOTES,
	QuoteLine,
	type Approval,
	type ChatState
} from './chat.ts';
import { LABEL_NAMES, linkable, Reader, type ReaderState } from './reader.ts';
import {
	FEED_FILTERS,
	parse,
	parseLabels,
	rowNumbers,
	SLASH_COMMANDS,
	slashCompletion,
	type FeedFilter
} from './slash.ts';
import {
	BACKGROUNDS,
	createTheme,
	pickScheme,
	THEME_CHOICES,
	type Background,
	type Rgb,
	type Theme,
	type ThemeChoice
} from './theme.ts';

const PAGE = 50;
/** Load the next page when the selection comes this close to the end. */
const PRELOAD = 8;
const NOTE_MS = 5_000;

export interface TuiOptions {
	client: HotaruClient;
	server: string;
	theme: ThemeChoice;
	background: Background;
	env: NodeJS.ProcessEnv;
	/** Keeps a /theme or /background choice for next time. */
	save: (choice: TuiConfig) => Promise<void>;
	terminal?: Terminal;
	/** Opens a link in the browser; tests stand in for it. */
	open?: (url: string) => void;
}

/** What the list shows: the stream (all, unread or starred), or search results. */
type View =
	| { kind: 'stream'; filter: FeedFilter; cursor: string | null }
	| { kind: 'search'; q: string; offset: number | null };

const FILTER_TITLES: Record<FeedFilter, string> = {
	all: 'Stream',
	unread: 'Stream · Unread',
	starred: 'Starred'
};

const viewTitle = (view: View) =>
	view.kind === 'stream' ? FILTER_TITLES[view.filter] : `Search · “${safe(view.q)}”`;

/** The keys 1 2 3 stand for the labels in their order. */
const LABEL_KEYS: Record<string, ItemLabel> = { '1': 'signal', '2': 'facts', '3': 'hype' };

/** Runs the TUI until you leave it. */
export async function runTui(options: TuiOptions): Promise<void> {
	const { client, env } = options;
	const terminal = options.terminal ?? new ProcessTerminal();
	const tui = new TuiAltScreen(terminal);
	const mode = getTerminalColorMode();

	let choice = options.theme;
	let background = options.background;
	let terminalBackground: Rgb | undefined;
	const themeFor = () =>
		createTheme({
			scheme: pickScheme(choice, terminalBackground, env),
			background,
			mode,
			terminalBackground
		});
	// One theme object for the whole run: a change copies into it, so components keep their hold.
	const theme: Theme = themeFor();

	let view: View = { kind: 'stream', filter: 'all', cursor: null };
	let loadedAt = new Date();
	let loading = false;
	const stream: StreamState = {
		theme,
		items: [],
		selected: 0,
		message: { text: 'Loading…', tone: 'quiet' }
	};
	const header = { theme, server: options.server, title: viewTitle(view), newItems: 0 };
	const status: Status = {
		theme,
		server: options.server,
		connection: 'connecting',
		unread: 0,
		approvals: 0,
		note: null,
		hint: '? help'
	};
	const reading: ReaderState = { theme, item: null, detail: null, error: null };
	const talk: ChatState = { theme, chat: null, error: null };
	const quoting = { theme, quotes: [] as StreamItem[] };
	let chatOpen = false;

	const list = new StreamList(stream);
	const scroll = new ScrollView(list, { primary: true, scrollbar: 'auto' });
	const reader = new Reader(reading);
	const readerScroll = new ScrollView(reader, { primary: true, scrollbar: 'auto' });
	const chatView = new ChatView(talk);
	const chatScroll = new ScrollView(chatView, { primary: true, scrollbar: 'auto', follow: 'end' });
	const editor = new Editor(tui, theme.editor, { paddingX: 1 });
	editor.setAutocompleteProvider(slashCompletion);

	let done!: () => void;
	const finished = new Promise<void>((resolve) => (done = resolve));
	const stop = new AbortController();
	let noteTimer: NodeJS.Timeout | undefined;

	const render = () => tui.requestRender();
	const note = (text: string, tone: NonNullable<Status['note']>['tone'] = 'quiet') => {
		status.note = { text, tone };
		clearTimeout(noteTimer);
		noteTimer = setTimeout(() => {
			status.note = null;
			render();
		}, NOTE_MS);
		render();
	};
	const failed = (error: unknown) => note(describe(error), 'error');

	// ── The ground ──────────────────────────────────────────────────────────────────────────
	let painted = '';
	const paint = () => {
		if (painted) terminal.write(painted);
		const next = themeFor();
		// The nested themes stay the same objects: the prompt holds on to them.
		const { markdown, editor: editorTheme, selectList } = theme;
		Object.assign(theme, next, { markdown, editor: editorTheme, selectList });
		Object.assign(markdown, next.markdown);
		Object.assign(selectList, next.selectList);
		editorTheme.borderColor = next.editor.borderColor;
		editor.borderColor = next.editor.borderColor;
		terminal.write(theme.enter);
		painted = theme.leave;
		reader.invalidate();
		chatView.invalidate();
		tui.invalidate();
		tui.requestRender(true);
	};
	// Give the terminal its own ground back even when the process ends without quit().
	const restoreGround = () => {
		if (painted && terminal instanceof ProcessTerminal) writeSync(1, painted);
	};
	process.once('exit', restoreGround);

	// ── The list ────────────────────────────────────────────────────────────────────────────
	/** One page of the view: its items, and where the next page starts. */
	const fetchPage = async (current: View, next: boolean) => {
		if (current.kind === 'stream') {
			const page = await client.stream({
				unread: current.filter === 'unread',
				starred: current.filter === 'starred',
				limit: PAGE,
				cursor: next ? current.cursor : undefined
			});
			status.unread = page.unreadCount;
			current.cursor = page.nextCursor;
			return page;
		}
		const result = await client.search({
			q: current.q,
			limit: PAGE,
			offset: next ? (current.offset ?? undefined) : undefined
		});
		current.offset = result.nextOffset;
		return { items: result.results };
	};
	const hasMore = () => (view.kind === 'stream' ? !!view.cursor : view.offset !== null);

	const load = async () => {
		loading = true;
		const current = view;
		const keep = stream.items[stream.selected]?.itemId;
		try {
			loadedAt = new Date();
			const page = await fetchPage(current, false);
			if (current !== view) return;
			stream.items = page.items;
			if (current.kind === 'stream') header.newItems = 0;
			stream.message =
				page.items.length || current.kind === 'stream'
					? null
					: { text: 'No matches.', tone: 'quiet' };
			const again = keep ? stream.items.findIndex((item) => item.itemId === keep) : -1;
			select(again === -1 ? 0 : again);
		} catch (error) {
			if (current !== view) return;
			stream.items = [];
			stream.message = { text: describe(error), tone: 'error' };
		} finally {
			loading = false;
			render();
		}
	};

	const more = async (quiet = false) => {
		if (loading) return;
		if (!hasMore()) {
			if (!quiet) note('That’s all of it.');
			return;
		}
		loading = true;
		const current = view;
		try {
			const page = await fetchPage(current, true);
			if (current !== view) return;
			stream.items = mergeStreamPage(stream.items, { ...page, nextCursor: null, unreadCount: 0 });
		} catch (error) {
			failed(error);
		} finally {
			loading = false;
			render();
		}
	};

	const show = (next: View) => {
		view = next;
		header.title = viewTitle(view);
		header.newItems = 0;
		stream.items = [];
		stream.selected = 0;
		stream.message = { text: 'Loading…', tone: 'quiet' };
		scroll.scrollToStart();
		closeReader();
		return load();
	};

	/** Moves the selection and scrolls it into view; near the end, the next page comes along. */
	const select = (index: number) => {
		const count = stream.items.length;
		stream.selected = count ? Math.min(count - 1, Math.max(0, index)) : 0;
		const line = stream.selected + StreamList.HEADER_LINES;
		const height = scroll.viewportHeight;
		if (height > 0) {
			if (line - StreamList.HEADER_LINES < scroll.scrollTop) {
				scroll.scrollTo(Math.max(0, line - StreamList.HEADER_LINES));
			} else if (line >= scroll.scrollTop + height) scroll.scrollTo(line - height + 1);
		}
		if (count - stream.selected <= PRELOAD && hasMore()) void more(true);
		render();
	};

	// ── Changes to items ────────────────────────────────────────────────────────────────────
	/**
	 * Changes items at once on screen, then on the server; puts them back when the server says no.
	 * `patchFor` gives each item's change, or nothing to leave it be.
	 */
	const change = async (
		targets: StreamItem[],
		patchFor: (item: StreamItem) => ItemPatchRequest | null,
		done?: string
	) => {
		const patches = new Map<string, ItemPatchRequest>();
		for (const item of targets) {
			const patch = patchFor(item);
			if (patch) patches.set(item.itemId, patch);
		}
		if (!patches.size) return;
		const before = new Map(targets.map((item) => [item.itemId, item]));
		const apply = (to: (item: StreamItem) => StreamItem) => {
			let unread = 0;
			stream.items = stream.items.map((item) => {
				if (!patches.has(item.itemId)) return item;
				const next = to(item);
				unread += Number(!next.readAt) - Number(!item.readAt);
				return next;
			});
			if (reading.item && patches.has(reading.item.itemId)) {
				const next = to(reading.item);
				if (stream.items.every((i) => i.itemId !== next.itemId)) {
					unread += Number(!next.readAt) - Number(!reading.item.readAt);
				}
				reading.item = next;
				if (reading.detail) reading.detail = { ...reading.detail, ...pickState(next) };
			}
			status.unread = Math.max(0, status.unread + unread);
			render();
		};
		apply((item) => applyItemPatch(item, patches.get(item.itemId)!));
		try {
			for (const [id, patch] of patches) await client.updateItem(id, patch);
			if (done) note(done);
		} catch (error) {
			apply((item) => before.get(item.itemId) ?? item);
			failed(error);
		}
	};

	const rows = (indexes: number[]) =>
		indexes.map((i) => stream.items[i]).filter((i): i is StreamItem => !!i);
	/** The item the keys act on: the one in the reader, else the selected row. */
	const current = () => (reading.item ? [reading.item] : rows([stream.selected]));

	const star = (targets: StreamItem[]) => {
		// One star for all of them: on unless they all have it already.
		const starred = !targets.every((item) => item.starredAt);
		return change(
			targets,
			() => ({ starred }),
			`${starred ? 'Starred' : 'Unstarred'} ${plural(targets.length, 'item')}.`
		);
	};
	const markRead = (targets: StreamItem[], read: boolean) =>
		change(
			targets,
			(item) => (!!item.readAt === read ? null : { read }),
			`${plural(targets.length, 'item')} ${read ? 'read' : 'unread'}.`
		);
	const toggleRead = (targets: StreamItem[]) =>
		markRead(
			targets,
			targets.some((item) => !item.readAt)
		);
	const setLabels = (targets: StreamItem[], labels: ItemLabel[]) =>
		change(
			targets,
			() => ({ labels }),
			labels.length
				? `Labels: ${labels.map((l) => LABEL_NAMES[l]).join(', ')}.`
				: 'Labels taken off.'
		);
	const flipLabel = (targets: StreamItem[], label: ItemLabel) => {
		const [item] = targets;
		if (item) void setLabels([item], toggleLabel(item.labels, label));
	};

	const openOriginal = (item: StreamItem | undefined) => {
		if (!item) return;
		if (!linkable(item.url)) return note('This item has no link to open.', 'warn');
		try {
			(options.open ?? openInBrowser)(item.url);
			note('Opened in the browser.');
			void change([item], (i) => (i.readAt ? null : { opened: true }));
		} catch (error) {
			failed(error);
		}
	};

	// ── The reader ──────────────────────────────────────────────────────────────────────────
	const headerView = new Header(header);
	const statusLine = new StatusLine(status);
	const quoteLine = new QuoteLine(quoting);
	const layout = (main: Component) =>
		new VStack([
			{ component: headerView, basis: 'auto' },
			{ component: main, basis: 0, grow: 1, minSize: 1 },
			{ component: statusLine, basis: 'auto' },
			{ component: quoteLine, basis: 'auto' },
			{ component: editor, basis: 'auto', shrink: 1, minSize: 3 }
		]);
	const listLayout = layout(scroll);
	const readerLayout = layout(readerScroll);
	const chatLayout = layout(chatScroll);
	let loadingDetail = 0;

	const openReader = (index: number) => {
		const item = stream.items[index];
		if (!item) return;
		select(index);
		reading.item = item;
		reading.detail = null;
		reading.error = null;
		reader.invalidate();
		readerScroll.scrollToStart();
		chatOpen = false;
		header.title = viewTitle(view);
		tui.setLayoutRoot(readerLayout);
		focusMain();
		const ask = ++loadingDetail;
		client.item(item.itemId).then(
			(detail) => {
				if (ask !== loadingDetail || reading.item?.itemId !== item.itemId) return;
				reading.detail = { ...detail, ...pickState(reading.item) };
				render();
			},
			(error) => {
				if (ask !== loadingDetail) return;
				reading.error = describe(error);
				render();
			}
		);
		// Opening it reads it, as on the web: a real read, for the stats.
		if (!item.readAt) void change([item], () => ({ opened: true }));
		render();
	};

	function closeReader() {
		if (!reading.item) return;
		reading.item = null;
		reading.detail = null;
		loadingDetail++;
		if (!chatOpen) tui.setLayoutRoot(listLayout);
		focusMain();
	}

	// ── The agent chat ──────────────────────────────────────────────────────────────────────
	/** Opens the chat in the main area; the prompt takes the keys, as you'll write. */
	const openChat = () => {
		chatOpen = true;
		header.title = 'Agent';
		tui.setLayoutRoot(chatLayout);
		chatScroll.scrollToEnd();
		if (!talk.chat) loadChat();
		focusPrompt();
	};
	/** Back to the reader or the list, whichever was there. */
	const closeChat = () => {
		chatOpen = false;
		header.title = viewTitle(view);
		tui.setLayoutRoot(reading.item ? readerLayout : listLayout);
		focusMain();
	};

	/** Approvals already shown, so each pops up once. */
	const shownApprovals = new Set<string>();
	let approvalPanel: { panel: ApprovalPanel; hide: () => void } | null = null;

	const applyChat = (chat: ChatResponse) => {
		talk.chat = chat;
		talk.error = null;
		status.approvals = chat.actions.length;
		const fresh = chat.actions.some((a) => !shownApprovals.has(a.id));
		if (!chat.actions.length) approvalPanel?.hide();
		else if (fresh && !tui.hasOverlay()) showApprovals();
		render();
	};

	const loadChat = () => {
		client.chat().then(
			(chat) => {
				// The changes already waiting when the TUI starts say so in the status line.
				for (const action of chat.actions) shownApprovals.add(action.id);
				applyChat(chat);
			},
			(error) => {
				talk.error = describe(error);
				render();
			}
		);
	};

	function showApprovals() {
		const approvals = () => (talk.chat?.actions ?? []) as Approval[];
		if (approvalPanel || !approvals().length) return;
		for (const action of approvals()) shownApprovals.add(action.id);
		const fromPrompt = editor.focused;
		const panel = new ApprovalPanel(() => theme, approvals);
		const handle = tui.showOverlay(panel, { width: 76, maxHeight: '80%' });
		const hide = () => {
			if (!approvalPanel) return;
			approvalPanel = null;
			handle.hide();
			if (fromPrompt) focusPrompt();
			else focusMain();
		};
		approvalPanel = { panel, hide };
		panel.onClose = hide;
		panel.onDecide = (approval, action) => {
			panel.busy = true;
			render();
			client.decideAgentAction(approval.id, action).then(
				(done) => {
					panel.busy = false;
					if (talk.chat) {
						applyChat({
							...talk.chat,
							actions: talk.chat.actions.filter((a) => a.id !== approval.id)
						});
					}
					note(
						done.status === 'failed'
							? `It failed: ${done.error ?? 'no reason given'}.`
							: action === 'confirm'
								? 'Done.'
								: 'Cancelled.',
						done.status === 'failed' ? 'error' : 'quiet'
					);
				},
				(error) => {
					panel.busy = false;
					failed(error);
				}
			);
		};
		render();
	}

	const send = async (text: string) => {
		const quotes = quoting.quotes;
		openChat();
		try {
			await client.sendChat(
				text,
				randomUUID(),
				quotes.length ? quotes.map((item) => item.itemId) : undefined
			);
			quoting.quotes = [];
			// Shown at once; the chat's events bring the agent's answer.
			if (talk.chat) {
				const last = talk.chat.messages.at(-1)?.id ?? 0;
				talk.chat = {
					...talk.chat,
					busy: true,
					pending: null,
					failure: null,
					messages: [
						...talk.chat.messages,
						{
							id: last + 0.5,
							role: 'user',
							text,
							at: new Date().toISOString(),
							quotes: quotes.map((q) => ({
								itemId: q.itemId,
								title: q.title,
								source: q.sourceTitle
							}))
						}
					]
				};
			}
			render();
		} catch (error) {
			editor.setText(text);
			failed(error);
		}
	};

	/** Puts an item with the next message, or takes it back. */
	const quote = (item: StreamItem | undefined) => {
		if (!item) return;
		const at = quoting.quotes.findIndex((q) => q.itemId === item.itemId);
		if (at !== -1) {
			quoting.quotes = quoting.quotes.filter((_, i) => i !== at);
			return note('Taken back.');
		}
		if (quoting.quotes.length >= MAX_QUOTES) {
			return note(`At most ${MAX_QUOTES} items go with a message.`, 'warn');
		}
		quoting.quotes = [...quoting.quotes, item];
		note('It goes with your next message to the agent.');
	};

	chatView.onKey = (data) => {
		const page = Math.max(1, chatScroll.viewportHeight - 2);
		if (matchesKey(data, 'down')) chatScroll.scrollBy(1);
		else if (matchesKey(data, 'up')) chatScroll.scrollBy(-1);
		else if (matchesKey(data, 'pageDown')) chatScroll.scrollBy(page);
		else if (matchesKey(data, 'pageUp')) chatScroll.scrollBy(-page);
		else if (matchesKey(data, 'home')) chatScroll.scrollToStart();
		else if (matchesKey(data, 'end')) chatScroll.scrollToEnd();
		else if (matchesKey(data, 'escape')) closeChat();
		else if (matchesKey(data, 'tab') || matchesKey(data, 'enter')) focusPrompt();
		// Anything typed starts a message.
		else if (data.length === 1 && data >= ' ') focusPrompt(editor.getText() + data);
		render();
	};

	const step = (by: number) => {
		const at = stream.items.findIndex((item) => item.itemId === reading.item?.itemId);
		const next = (at === -1 ? stream.selected : at) + by;
		if (next < 0) return note('This is the first one.');
		if (next >= stream.items.length) {
			if (hasMore()) {
				return void more(true).then(() => {
					if (next < stream.items.length) openReader(next);
				});
			}
			return note('That’s the last one.');
		}
		openReader(next);
	};

	reader.onKey = (data) => {
		const page = Math.max(1, readerScroll.viewportHeight - 2);
		if (data === 'j' || matchesKey(data, 'down')) readerScroll.scrollBy(1);
		else if (data === 'k' || matchesKey(data, 'up')) readerScroll.scrollBy(-1);
		else if (data === ' ' || matchesKey(data, 'pageDown')) readerScroll.scrollBy(page);
		else if (data === 'b' || matchesKey(data, 'pageUp')) readerScroll.scrollBy(-page);
		else if (data === 'g' || matchesKey(data, 'home')) readerScroll.scrollToStart();
		else if (data === 'G' || matchesKey(data, 'end')) readerScroll.scrollToEnd();
		else if (data === 'n' || matchesKey(data, 'right')) step(1);
		else if (data === 'p' || matchesKey(data, 'left')) step(-1);
		else if (matchesKey(data, 'escape') || data === 'q' || data === 'h') closeReader();
		else if (data === 'o') openOriginal(reading.item ?? undefined);
		else if (data === 'a') openChat();
		else if (data === 'c') quote(reading.item ?? undefined);
		else if (data === 's') void star(current());
		else if (data === 'u') void toggleRead(current());
		else if (LABEL_KEYS[data]) flipLabel(current(), LABEL_KEYS[data]);
		else if (data === '/' || data === ':') focusPrompt('/');
		else if (matchesKey(data, 'tab') || data === 'i') focusPrompt();
		else if (data === '?') help();
		render();
	};

	// ── Live updates ────────────────────────────────────────────────────────────────────────
	const follow = () => {
		let opens = 0;
		void client.events({
			on: {
				items: (event) => {
					header.newItems = reduceItemsEvent(header.newItems, event);
					render();
				}
			},
			onOpen: () => {
				status.connection = 'live';
				render();
				// Back after a dropped connection: count what came while it was down.
				if (++opens > 1) {
					client.newItems(loadedAt).then(
						({ count }) => {
							header.newItems = count;
							render();
						},
						() => {}
					);
				}
			},
			onError: (error) => {
				const code = (error as { status?: number }).status;
				status.connection = 'offline';
				if (code === 401 || code === 403) {
					note('The server refused live updates for this token.', 'warn');
				}
				render();
			},
			signal: stop.signal
		});
	};

	const followChat = () => {
		void client.chatEvents({
			on: { chat: applyChat },
			onOpen: () => {
				// Back after a dropped connection: the events carry all of the chat, but ask anyway.
				if (talk.chat) client.chat().then(applyChat, () => {});
			},
			onError: () => {},
			signal: stop.signal
		});
	};

	// ── Focus and keys ──────────────────────────────────────────────────────────────────────
	/** The chat, the reader, or the list: whichever is in the main area. */
	function focusMain() {
		tui.setFocus(chatOpen ? chatView : reading.item ? reader : list);
		status.hint = chatOpen || reading.item ? 'Esc back · ? help' : '? help';
		render();
	}
	const focusPrompt = (text?: string) => {
		if (text !== undefined) editor.setText(text);
		tui.setFocus(editor);
		status.hint = 'Esc back';
		render();
	};

	const quit = () => {
		stop.abort();
		clearTimeout(noteTimer);
		if (painted) terminal.write(painted);
		painted = '';
		process.removeListener('exit', restoreGround);
		// Back to the shell as it was, like less or vim: no copy of the last screen in the scrollback.
		tui.stop({ preserveScreen: true });
		done();
	};

	const help = () => {
		const keys: [string, string][] = [
			['j k ↓ ↑', 'Move (in the reader: scroll)'],
			['Enter', 'Read the item; Esc comes back'],
			['n p', 'Next, previous item in the reader'],
			['o', 'Open the original in the browser'],
			['s', 'Star or unstar'],
			['u', 'Read or unread'],
			['1 2 3', 'Label Signal, Facts, Hype (on or off)'],
			['r', 'New items: load the list again'],
			['a', 'The agent chat; Esc comes back'],
			['c', 'Send the item along with your next message'],
			['/ Tab', 'The prompt (Esc comes back)'],
			['q', 'Leave (in the reader: back to the list)']
		];
		const panel = new Panel(
			() => theme,
			'Keys and commands',
			() => [
				...keys.map(([k, what]) => `${theme.fg('ink', k.padEnd(10))}${theme.fg('ink-2', what)}`),
				'',
				...SLASH_COMMANDS.map(
					(c) =>
						`${theme.fg('ink', `/${c.name}${c.args ? ` ${c.args}` : ''}`.padEnd(32))}${theme.fg('ink-3', c.summary)}`
				),
				'',
				theme.fg('ink-3', 'Numbers name the rows as the list shows them: /star 3 5.'),
				theme.fg('ink-3', 'Anything else you type goes to the agent.'),
				theme.fg('ink-3', 'Esc closes this.')
			]
		);
		const fromPrompt = editor.focused;
		const handle = tui.showOverlay(panel, { width: 80, maxHeight: '90%' });
		panel.onClose = () => {
			handle.hide();
			if (fromPrompt) focusPrompt();
			else focusMain();
		};
	};

	list.onKey = (data) => {
		const page = Math.max(1, scroll.viewportHeight - 2);
		if (data === 'j' || matchesKey(data, 'down')) select(stream.selected + 1);
		else if (data === 'k' || matchesKey(data, 'up')) select(stream.selected - 1);
		else if (data === 'g' || matchesKey(data, 'home')) select(0);
		else if (data === 'G' || matchesKey(data, 'end')) select(stream.items.length - 1);
		else if (matchesKey(data, 'pageDown')) select(stream.selected + page);
		else if (matchesKey(data, 'pageUp')) select(stream.selected - page);
		else if (matchesKey(data, 'enter') || data === 'l') openReader(stream.selected);
		else if (data === 'o') openOriginal(stream.items[stream.selected]);
		else if (data === 'a') openChat();
		else if (data === 'c') quote(stream.items[stream.selected]);
		else if (data === 's') void star(rows([stream.selected]));
		else if (data === 'u') void toggleRead(rows([stream.selected]));
		else if (LABEL_KEYS[data]) flipLabel(rows([stream.selected]), LABEL_KEYS[data]);
		else if (data === 'r') void load();
		else if (data === '/' || data === ':') focusPrompt('/');
		else if (matchesKey(data, 'tab') || data === 'i') focusPrompt();
		else if (data === '?') help();
		else if (data === 'q') quit();
		else if (matchesKey(data, 'escape') && view.kind === 'search') {
			void show({ kind: 'stream', filter: 'all', cursor: null });
		}
	};
	list.onClickRow = (index, clicks) => (clicks > 1 ? openReader(index) : select(index));

	tui.addInputListener((data) => {
		if (matchesKey(data, 'ctrl+c')) {
			quit();
			return { consume: true };
		}
		if (matchesKey(data, 'escape') && editor.focused && !editor.isShowingAutocomplete()) {
			focusMain();
			return { consume: true };
		}
		return undefined;
	});

	// ── The prompt ──────────────────────────────────────────────────────────────────────────
	/** The rows a command names, or the item in the reader (or the selected row) without numbers. */
	const named = (args: string[]) =>
		args.length ? rows(rowNumbers(args, stream.items.length)) : current();

	const run = async (name: string, args: string[]) => {
		switch (name) {
			case 'feed': {
				const wanted = (args[0] ?? 'all').toLowerCase();
				if (!FEED_FILTERS.includes(wanted as FeedFilter)) {
					return note(`Show which? ${FEED_FILTERS.join(', ')}.`, 'warn');
				}
				return show({ kind: 'stream', filter: wanted as FeedFilter, cursor: null });
			}
			case 'search': {
				const q = args.join(' ').trim();
				if (!q) return note('Search for what? /search fireflies', 'warn');
				return show({ kind: 'search', q, offset: null });
			}
			case 'more':
				return more();
			case 'refresh':
				return load();
			case 'open': {
				const [index] = rowNumbers(args.slice(0, 1), stream.items.length);
				return openReader(index!);
			}
			case 'star':
				return star(named(args));
			case 'read':
				return markRead(named(args), true);
			case 'unread':
				return markRead(named(args), false);
			case 'label': {
				// Numbers first, then the labels: /label 3 signal facts, /label 3 none.
				const numbers = args.filter((a) => /^[\d,-]+$/.test(a));
				const labels = parseLabels(args.filter((a) => !numbers.includes(a)));
				return setLabels(named(numbers), labels);
			}
			case 'theme': {
				const wanted = (args[0] ?? '').toLowerCase();
				if (!THEME_CHOICES.includes(wanted as ThemeChoice)) {
					return note(`The theme is ${choice}. Pick ${THEME_CHOICES.join(', ')}.`);
				}
				choice = wanted as ThemeChoice;
				paint();
				await options.save({ theme: choice });
				return note(`Theme: ${choice}${choice === 'auto' ? ` (${theme.scheme} now)` : ''}.`);
			}
			case 'background': {
				const wanted = (args[0] ?? '').toLowerCase();
				if (!BACKGROUNDS.includes(wanted as Background)) {
					return note(`The background is ${background}. Pick ${BACKGROUNDS.join(' or ')}.`);
				}
				background = wanted as Background;
				paint();
				await options.save({ background });
				return note(`Background: ${background}.`);
			}
			case 'chat':
				return openChat();
			case 'changes':
				if (!talk.chat?.actions.length) return note('No changes wait for you.');
				return showApprovals();
			case 'help':
				return help();
			case 'quit':
				return quit();
		}
	};

	editor.onSubmit = (text) => {
		const parsed = parse(text);
		editor.setText('');
		if (parsed.kind === 'empty') return focusMain();
		editor.addToHistory(text);
		if (parsed.kind === 'unknown') {
			return note(`No command "/${parsed.name}". /help lists them.`, 'warn');
		}
		if (parsed.kind === 'message') return void send(parsed.text);
		// A command done, the keys go back to the main area; these keep their own focus.
		if (!['help', 'quit', 'chat', 'changes'].includes(parsed.name)) focusMain();
		run(parsed.name, parsed.args).catch(failed);
	};

	// ── Start ───────────────────────────────────────────────────────────────────────────────
	tui.start();
	terminal.setTitle('Hotaru');
	// Ask the terminal for its background before painting ours, for `auto` and for mixing the
	// hairlines over it in the transparent background.
	const colors = await tui.queryTerminalColors({ timeoutMs: 250 }).catch(() => ({}));
	terminalBackground = (colors as { background?: Rgb }).background;
	tui.onTerminalColorSchemeChange(() => {
		if (choice !== 'auto' || background === 'solid') return;
		void tui.queryTerminalColors({ timeoutMs: 250 }).then((c) => {
			terminalBackground = c.background ?? terminalBackground;
			paint();
		});
	});
	tui.setTerminalColorSchemeNotifications(true);
	paint();

	tui.setLayoutRoot(listLayout);
	focusMain();
	void load();
	follow();
	loadChat();
	followChat();
	await finished;
}

/** The state of an item that changes as you use it, to carry over to its detail. */
function pickState(item: StreamItem) {
	const { readAt, starredAt, vote, voteReason, labels, labeledAt } = item;
	return { readAt, starredAt, vote, voteReason, labels, labeledAt };
}

/** Opens a link with the system's opener, detached, so the TUI goes on. */
function openInBrowser(url: string) {
	const [command, args] =
		process.platform === 'darwin'
			? ['open', [url]]
			: process.platform === 'win32'
				? // Not `cmd /c start`: cmd would read & and | in a feed's link as commands.
					['rundll32', ['url.dll,FileProtocolHandler', url]]
				: ['xdg-open', [url]];
	const child = spawn(command, args as string[], { detached: true, stdio: 'ignore' });
	child.on('error', () => {});
	child.unref();
}

/** An error, for the status line. */
function describe(error: unknown) {
	if (error instanceof HotaruApiError)
		return error.detail ?? `The server answered HTTP ${error.status}.`;
	if (error instanceof TypeError && error.message === 'fetch failed')
		return 'Couldn’t reach the server.';
	return error instanceof Error ? error.message : String(error);
}
