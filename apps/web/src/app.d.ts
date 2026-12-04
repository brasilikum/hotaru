// See https://svelte.dev/docs/kit/types#app.d.ts
import type { ApiTokenScope, UserProfile } from '@hotaru/core';

declare global {
	namespace App {
		interface Locals {
			/** The logged-in user, or null on public pages. */
			user: UserProfile | null;
			/** session: browser cookie. token: personal API token (only under /api). */
			authMethod: 'session' | 'token' | null;
			tokenScope: ApiTokenScope | null;
		}
		interface PageState {
			/** The item open in the reader over the stream (shallow routing, SI-528). */
			readerId?: string;
		}
	}
}

export {};
