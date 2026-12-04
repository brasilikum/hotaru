// A YouTube video's transcript (SI-535), from its captions: the ones the uploader added, or
// YouTube's automatic ones. The watch page lists caption tracks whose URLs answer a server with
// nothing, so the track list comes from YouTube's player API (InnerTube) as the Android app
// asks for it. Neither costs API quota. YouTube may change or block this at any time; a video
// without a transcript keeps its description. docs/extraction.md

import { fetch as undiciFetch } from 'undici';
import { youtubeDispatcher, youtubeProxyLabel } from './http.ts';

const PLAYER_URL = 'https://www.youtube.com/youtubei/v1/player?prettyPrint=false';
const ANDROID_VERSION = '20.10.38';
const ANDROID_USER_AGENT = `com.google.android.youtube/${ANDROID_VERSION} (Linux; U; Android 14) gzip`;
const TIMEOUT_MS = 20_000;
/** A transcript of a very long stream is cut here: about 50,000 words. */
export const MAX_TRANSCRIPT_CHARS = 300_000;

/** `blocked`: YouTube asks this server to sign in ("confirm you're not a bot"). */
export type TranscriptErrorKind = 'none' | 'unavailable' | 'fetch' | 'blocked';

/** Why there is no transcript, in words for the Executions view. */
export class TranscriptError extends Error {
	readonly kind: TranscriptErrorKind;
	constructor(kind: TranscriptErrorKind, message: string) {
		super(message);
		this.name = 'TranscriptError';
		this.kind = kind;
	}
}

export interface Transcript {
	text: string;
	/** The track's language, such as `en` or `de-DE`. */
	language: string;
	/** YouTube's automatic captions, not the uploader's. */
	generated: boolean;
}

export interface TranscriptOptions {
	fetch?: typeof fetch;
	/** For tests. Default: YOUTUBE_PLAYER_URL (e2e tests point it at nothing), else YouTube's. */
	playerUrl?: string;
	signal?: AbortSignal;
	/**
	 * The language the video is likely in, such as `ko` from a Korean title: which track to read
	 * when YouTube doesn't say what is spoken.
	 */
	language?: string;
}

interface CaptionTrack {
	baseUrl: string;
	languageCode: string;
	kind?: string;
}

/** The player API's caption list. A dubbed video lists one audio track per language. */
export interface CaptionTracklist {
	captionTracks?: CaptionTrack[];
	/** `audioTrackId` is "<language>.<n>", such as `en-US.4`; dubs are `.10`. */
	audioTracks?: { audioTrackId?: string }[];
	/** The original audio, the one spoken in the video. */
	defaultAudioTrackIndex?: number;
}

/** Fetches the transcript of a video. Throws TranscriptError. */
export async function fetchTranscript(
	videoId: string,
	options: TranscriptOptions = {}
): Promise<Transcript> {
	const request = options.fetch ?? youtubeFetch();
	const timeout = AbortSignal.timeout(TIMEOUT_MS);
	const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
	/** Only the stage stopping is passed on; a timeout is YouTube not answering. */
	const rethrowIfStopped = () => {
		if (options.signal?.aborted) throw options.signal.reason;
	};

	let player: {
		playabilityStatus?: { status?: string; reason?: string };
		captions?: { playerCaptionsTracklistRenderer?: CaptionTracklist };
	};
	try {
		const playerUrl = options.playerUrl ?? process.env.YOUTUBE_PLAYER_URL ?? PLAYER_URL;
		const response = await request(playerUrl, {
			method: 'POST',
			headers: { 'content-type': 'application/json', 'user-agent': ANDROID_USER_AGENT },
			body: JSON.stringify({
				context: {
					client: {
						clientName: 'ANDROID',
						clientVersion: ANDROID_VERSION,
						androidSdkVersion: 34,
						hl: 'en'
					}
				},
				videoId
			}),
			signal
		});
		if (!response.ok) throw new Error(`HTTP ${response.status}`);
		player = (await response.json()) as typeof player;
	} catch (error) {
		rethrowIfStopped();
		throw new TranscriptError('fetch', `YouTube didn’t answer: ${failureOf(error, timeout)}.`);
	}

	const status = player.playabilityStatus?.status;
	const reason = player.playabilityStatus?.reason ?? '';
	if (status === 'LOGIN_REQUIRED' && /\bbot\b/i.test(reason)) {
		throw new TranscriptError('blocked', blockedMessage());
	}
	if (status && status !== 'OK') {
		throw new TranscriptError(
			'unavailable',
			`YouTube won’t show the video: ${player.playabilityStatus?.reason ?? status}.`
		);
	}
	const tracklist = player.captions?.playerCaptionsTracklistRenderer;
	const track = pickTrack(
		tracklist?.captionTracks ?? [],
		spokenLanguage(tracklist),
		options.language
	);
	if (!track) throw new TranscriptError('none', 'The video has no captions.');

	let xml: string;
	try {
		// Without `fmt`, the track comes as plain timed text: <text start dur>…</text>.
		const url = new URL(track.baseUrl.replace(/&fmt=[^&]*/, ''));
		// The address comes from YouTube's answer: only ever fetch YouTube with it.
		if (url.protocol !== 'https:' || !/(^|\.)youtube\.(com|test)$/.test(url.hostname))
			throw new Error('the caption link isn’t on youtube.com');
		const response = await request(url.href, {
			headers: { 'user-agent': ANDROID_USER_AGENT },
			signal
		});
		if (!response.ok) throw new Error(`HTTP ${response.status}`);
		xml = await response.text();
	} catch (error) {
		rethrowIfStopped();
		throw new TranscriptError('fetch', `The captions didn’t load: ${failureOf(error, timeout)}.`);
	}
	const text = parseTimedText(xml);
	if (!text) throw new TranscriptError('none', 'The captions are empty.');
	return {
		text: text.slice(0, MAX_TRANSCRIPT_CHARS),
		language: track.languageCode,
		generated: track.kind === 'asr'
	};
}

/** fetch, through YOUTUBE_PROXY_URL when there is one. */
function youtubeFetch(): typeof fetch {
	let dispatcher;
	try {
		dispatcher = youtubeDispatcher();
	} catch (error) {
		throw new TranscriptError('fetch', (error as Error).message);
	}
	if (!dispatcher) return fetch;
	return ((input: string, init?: Parameters<typeof undiciFetch>[1]) =>
		undiciFetch(input, { ...init, dispatcher })) as unknown as typeof fetch;
}

/** What to do when YouTube blocks this server, with or without a proxy. */
function blockedMessage(): string {
	const proxy = youtubeProxyLabel();
	return proxy
		? `YouTube asks to sign in even through YOUTUBE_PROXY_URL (${proxy}): it blocks that connection too. Try another proxy. See docs/youtube.md.`
		: 'YouTube asks this server to sign in: it blocks many data-center addresses. Set YOUTUBE_PROXY_URL to ask YouTube through another connection. See docs/youtube.md.';
}

function failureOf(error: unknown, timeout: AbortSignal): string {
	return timeout.aborted ? 'it took too long' : (error as Error).message;
}

/**
 * The language spoken in the video, from its original audio track, such as `en`. Undefined when
 * the video lists no audio tracks (it isn't dubbed).
 */
export function spokenLanguage(tracklist: CaptionTracklist | undefined): string | undefined {
	const original = tracklist?.audioTracks?.[tracklist.defaultAudioTrackIndex ?? 0];
	return original?.audioTrackId?.split('.')[0]?.split('-')[0] || undefined;
}

/**
 * The track that says best what is spoken: the uploader's in the spoken language, then YouTube's
 * automatic one in it, then any of the uploader's (which may be a translation). A dubbed video
 * has automatic tracks in every dub's language, so the spoken one comes from the original audio
 * track; without one, a video has a single automatic track, in its spoken language. Without
 * either, `likely` (from the title) says it: a channel that adds subtitles in many languages
 * lists them alphabetically, Arabic first.
 */
export function pickTrack(
	tracks: CaptionTrack[],
	spoken?: string,
	likely?: string
): CaptionTrack | undefined {
	const base = (track: CaptionTrack) => track.languageCode.split('-')[0];
	const automatic = tracks.filter((track) => track.kind === 'asr');
	const own = tracks.filter((track) => track.kind !== 'asr');
	const language = spoken ?? (automatic.length === 1 ? base(automatic[0]!) : likely);
	return (
		(language && own.find((track) => base(track) === language)) ||
		(language && automatic.find((track) => base(track) === language)) ||
		own[0] ||
		automatic[0]
	);
}

const ENTITIES: Record<string, string> = {
	amp: '&',
	lt: '<',
	gt: '>',
	quot: '"',
	apos: "'",
	nbsp: ' '
};

function decodeEntities(value: string): string {
	return value.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (match, entity: string) => {
		if (entity[0] === '#') {
			const code =
				entity[1] === 'x' || entity[1] === 'X'
					? parseInt(entity.slice(2), 16)
					: parseInt(entity.slice(1), 10);
			return Number.isInteger(code) && code >= 0 && code <= 0x10ffff
				? String.fromCodePoint(code)
				: match;
		}
		return ENTITIES[entity.toLowerCase()] ?? match;
	});
}

/** The plain text of a timed-text track, its lines joined into one paragraph. */
export function parseTimedText(xml: string): string {
	const lines: string[] = [];
	for (const match of xml.matchAll(/<text\b[^>]*>([\s\S]*?)<\/text>/g)) {
		// Tags (such as <font>) are stripped after the first decoding, before the second: YouTube
		// escapes the captions' own entities once more (&amp;#39; is an apostrophe), so a "<" the
		// caption itself says only appears then.
		const line = decodeEntities(decodeEntities(match[1] ?? '').replace(/<[^>]+>/g, ''))
			.replace(/\s+/g, ' ')
			.trim();
		if (line) lines.push(line);
	}
	return lines.join(' ');
}
