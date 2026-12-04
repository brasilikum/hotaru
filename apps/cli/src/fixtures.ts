/** Items as the API sends them, for the specs. */
export const item = {
	itemId: 'i1',
	title: 'Fireflies at dusk',
	url: 'https://a.test/fireflies',
	author: null,
	excerpt: 'They glow.',
	imageUrl: null,
	screenshot: false,
	media: null,
	publishedAt: '2026-11-15T10:00:00.000Z',
	undated: false,
	videoKind: null,
	wordCount: null,
	sourceId: 's1',
	sourceSiteUrl: null,
	sourceTitle: 'Night Notes',
	sourceType: 'rss',
	sourceWeight: 1,
	readAt: null,
	starredAt: null,
	vote: 0,
	voteReason: null,
	labels: ['signal'],
	labeledAt: '2026-11-15T11:00:00.000Z',
	raindropStatus: null,
	readwiseStatus: null,
	mymindStatus: null,
	gate: null,
	gateReason: null,
	worth: null,
	signal: null,
	facts: null,
	hype: null,
	alwaysShow: false,
	summary: null,
	keywords: [],
	storySize: 1,
	alsoCoveredBy: [],
	storySplit: false
};

export const itemDetail = {
	...item,
	content: null,
	contentPrunedAt: null,
	contentExtractedAt: null,
	extractionError: null,
	hasTranscript: false,
	keyPoints: [],
	summaryLanguage: null,
	originalLanguage: null
};

export const me = {
	user: { id: 'u1', name: 'Ada', email: 'ada@x.test', username: 'ada', role: 'user' },
	auth: { method: 'token', scope: 'write' }
};
