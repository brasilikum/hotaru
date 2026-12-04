import { runtime, tasteOverview } from '@hotaru/core';
import type { PageServerLoad } from './$types';

/**
 * The feedback loop (SI-546): what Hotaru learned from your votes and labels, the weight changes
 * it made or proposes, and how often the AI agrees with your labels. Reviews and decisions go
 * through /api/v1/taste, from the page. docs/feedback.md
 */
export const load: PageServerLoad = ({ locals }) => tasteOverview(runtime().db, locals.user!.id);
