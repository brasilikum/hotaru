// Whether the signed-in reader may use AI (SI-578): an admin, or someone with their own OpenRouter
// key. Only admins may use the instance's key, so for anyone else every AI feature is off until
// they add one under Settings → Costs. The server refuses such calls either way (403 `no_key`);
// this only lets the app say so before a click. From the app layout's data, which a saved or
// removed key reloads.
import { page } from '$app/state';

export type AiAccess = 'own' | 'instance' | 'none';

/** The reader's access, as the app layout loaded it. */
export const aiAccess = (): AiAccess => (page.data.aiAccess as AiAccess | undefined) ?? 'none';

/** True when the reader's AI features are off. */
export const aiOff = (): boolean => aiAccess() === 'none';
