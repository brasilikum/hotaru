/** Links into the Hotaru web app. */

/** The Sources page with this subscription's editor open (`?edit=`, SI-570). */
export function subscriptionUrl(instance: string, subscriptionId: string): string {
	return `${instance}/sources?edit=${encodeURIComponent(subscriptionId)}`;
}

/** The settings page where you make API tokens. */
export function tokensUrl(instance: string): string {
	return `${instance}/settings/tokens`;
}
