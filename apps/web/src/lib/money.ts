/**
 * US dollars for the cost views (SI-534). Pipeline calls cost fractions of a cent, so small
 * amounts keep two significant digits instead of rounding to $0.00.
 */
export function usd(amount: number): string {
	if (amount === 0) return '$0.00';
	if (Math.abs(amount) >= 0.01) return `$${amount.toFixed(2)}`;
	const digits = Math.min(8, 1 - Math.floor(Math.log10(Math.abs(amount))));
	return `$${amount.toFixed(digits)}`;
}
