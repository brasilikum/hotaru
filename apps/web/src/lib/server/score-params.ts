// The stream's score sort and bounds as query parameters (SI-541): `sort`, `minSignal`,
// `minFacts`, `maxHype` (0–1); and by one of the user's checks (SI-567): `check`, `checkMin`,
// `checkMax`, `checkChoice`, `sort=check_high|check_low`. The API answers 400 to a bad one (404
// to an unknown check); the page ignores it. docs/scores.md, docs/checks.md
import {
	CHECK_SORTS,
	CheckError,
	getCheck,
	isCheckSort,
	STREAM_SORTS,
	type Check,
	type CheckFilter,
	type CheckSort,
	type Db,
	type ScoreFilter,
	type StreamSort
} from '@hotaru/core';
import type { ScoreFilter as ApiScoreFilter } from '@hotaru/sdk';
import { error } from '@sveltejs/kit';

const BOUNDS = ['minSignal', 'minFacts', 'maxHype'] as const;
const SORTS: readonly string[] = [...STREAM_SORTS, ...CHECK_SORTS];

export interface ScoreParams {
	sort: StreamSort | CheckSort;
	/** Undefined when no bound is set and no check is named. */
	scores: ScoreFilter | undefined;
}

/** Whose stream: a check named in the request must be theirs. */
export interface StreamOwner {
	db: Db;
	userId: string;
}

const isSort = (value: string): value is StreamSort | CheckSort => SORTS.includes(value);

/** A bound: a number from 0 to 1, rounded to two places. Undefined when absent, null when invalid. */
function bound(value: string | null | number | undefined): number | undefined | null {
	if (value === null || value === undefined || value === '') return undefined;
	const number = Number(value);
	if (!Number.isFinite(number) || number < 0 || number > 1) return null;
	return Math.round(number * 100) / 100;
}

const given = (value: unknown) => value !== null && value !== undefined && value !== '';

export interface CheckParams {
	check?: string | null;
	checkMin?: string | number | null;
	checkMax?: string | number | null;
	checkChoice?: string | number | null;
}

/**
 * The check filter of a request (SI-567), validated against the user's check: bounds for a
 * yes/no or a scale, an option for a choice. `strict` answers 404 for a check that isn't the
 * user's and 400 for a bound that doesn't fit; otherwise those are left out. `sortable` is false
 * for a choice, which has no order.
 */
export function checkFilter(
	{ db, userId }: StreamOwner,
	params: CheckParams,
	{ strict = true, sort }: { strict?: boolean; sort?: StreamSort | CheckSort } = {}
): { filter: CheckFilter; sortable: boolean } | undefined {
	const id = params.check || undefined;
	const sortsByCheck = sort !== undefined && isCheckSort(sort);
	if (!id) {
		if (strict && sortsByCheck) error(400, `sort=${sort} needs check=<id>.`);
		if (strict && [params.checkMin, params.checkMax, params.checkChoice].some(given))
			error(400, 'Name the check: check=<id>.');
		return undefined;
	}
	let found;
	try {
		found = getCheck(db, userId, id);
	} catch (e) {
		if (!(e instanceof CheckError)) throw e;
		if (strict) error(404, 'No such check.');
		return undefined;
	}
	return {
		filter: boundsFor(found, params, strict, sortsByCheck),
		sortable: found.type !== 'choice'
	};
}

/** The bounds a request sets on a check: checkMin and checkMax, or a choice's checkChoice. */
function boundsFor(
	check: Check,
	params: CheckParams,
	strict: boolean,
	sortsByCheck: boolean
): CheckFilter {
	const filter: CheckFilter = { checkId: check.id };
	if (check.type === 'choice') {
		if (strict && (given(params.checkMin) || given(params.checkMax)))
			error(400, 'A choice check takes checkChoice, not checkMin or checkMax.');
		if (strict && sortsByCheck) error(400, 'A choice check can’t be sorted by.');
		if (given(params.checkChoice)) {
			const choice = Number(params.checkChoice);
			if (Number.isInteger(choice) && choice >= 0 && choice < (check.options?.length ?? 0))
				filter.choice = choice;
			else if (strict) error(400, 'Invalid checkChoice: use an option’s index.');
		}
		return filter;
	}
	if (strict && given(params.checkChoice)) error(400, 'Only a choice check takes checkChoice.');
	for (const key of ['checkMin', 'checkMax'] as const) {
		const value = bound(params[key]);
		if (value === null && strict) error(400, `Invalid ${key}: use a number from 0 to 1.`);
		if (value !== null && value !== undefined) filter[key === 'checkMin' ? 'min' : 'max'] = value;
	}
	return filter;
}

/** Core's score filter as the SDK and the page's links take it: flat query parameters. */
export function apiScores(scores: ScoreFilter | undefined): ApiScoreFilter {
	if (!scores) return {};
	const { check, ...rest } = scores;
	return {
		...rest,
		...(check
			? {
					check: check.checkId,
					checkMin: check.min,
					checkMax: check.max,
					checkChoice: check.choice
				}
			: {})
	};
}

/**
 * The score sort and bounds of a request. `strict` (the API) answers 400 to a bad value; the
 * page leaves it out, as it does a tag that no longer exists.
 */
export function scoreParams(
	params: URLSearchParams,
	owner: StreamOwner,
	{ strict = true } = {}
): ScoreParams {
	const sortParam = params.get('sort') ?? 'newest';
	let sort: StreamSort | CheckSort = 'newest';
	if (isSort(sortParam)) sort = sortParam;
	else if (strict)
		error(400, 'Invalid sort: use newest, foryou, signal, facts, hype, check_high or check_low.');

	let scores: ScoreFilter | undefined;
	for (const key of BOUNDS) {
		const value = bound(params.get(key));
		if (value === null && strict) error(400, `Invalid ${key}: use a number from 0 to 1.`);
		if (value !== null && value !== undefined) (scores ??= {})[key] = value;
	}
	const check = checkFilter(
		owner,
		{
			check: params.get('check'),
			checkMin: params.get('checkMin'),
			checkMax: params.get('checkMax'),
			checkChoice: params.get('checkChoice')
		},
		{ strict, sort }
	);
	if (check) (scores ??= {}).check = check.filter;
	// The page drops a sort by a check it can't use, as it drops the check.
	if (isCheckSort(sort) && !check?.sortable) sort = 'newest';
	return { sort, scores };
}
