/**
 * Launch screens for Hotaru added to an iOS or iPadOS home screen. Safari shows one only when
 * its media query matches the device exactly, so every screen size gets its own image.
 * brand/generate.ts renders the images from this list; the root layout links them.
 * iPhones launch upright, iPads in either orientation.
 *
 * iPadOS ignores the orientation in the media query: launched in landscape, it stretches the
 * portrait image across the screen (WebKit bug 241799). So iPads get a plain night sky, which
 * looks the same stretched, and only iPhones get the character.
 */
type Device = { width: number; height: number; ratio: 2 | 3; landscape?: boolean };

const DEVICES: Device[] = [
	// iPhone
	{ width: 440, height: 956, ratio: 3 }, // 16 Pro Max, 17 Pro Max
	{ width: 402, height: 874, ratio: 3 }, // 16 Pro, 17, 17 Pro
	{ width: 420, height: 912, ratio: 3 }, // Air
	{ width: 430, height: 932, ratio: 3 }, // 14 Pro Max, 15 Plus, 15 Pro Max, 16 Plus
	{ width: 393, height: 852, ratio: 3 }, // 14 Pro, 15, 15 Pro, 16
	{ width: 428, height: 926, ratio: 3 }, // 12 Pro Max, 13 Pro Max, 14 Plus
	{ width: 390, height: 844, ratio: 3 }, // 12, 13, 14, 16e
	{ width: 375, height: 812, ratio: 3 }, // X, XS, 11 Pro, 12 mini, 13 mini
	{ width: 414, height: 896, ratio: 3 }, // XS Max, 11 Pro Max
	{ width: 414, height: 896, ratio: 2 }, // XR, 11
	{ width: 414, height: 736, ratio: 3 }, // 8 Plus
	{ width: 375, height: 667, ratio: 2 }, // 8, SE
	// iPad
	{ width: 1032, height: 1376, ratio: 2, landscape: true }, // Pro 13" (M4)
	{ width: 1024, height: 1366, ratio: 2, landscape: true }, // Pro 12.9", Air 13"
	{ width: 834, height: 1210, ratio: 2, landscape: true }, // Pro 11" (M4)
	{ width: 834, height: 1194, ratio: 2, landscape: true }, // Pro 11", Air 11"
	{ width: 820, height: 1180, ratio: 2, landscape: true }, // Air 10.9", iPad 10th
	{ width: 810, height: 1080, ratio: 2, landscape: true }, // iPad 10.2"
	{ width: 744, height: 1133, ratio: 2, landscape: true }, // mini 6th
	{ width: 834, height: 1112, ratio: 2, landscape: true }, // Air 10.5"
	{ width: 768, height: 1024, ratio: 2, landscape: true } // iPad 9.7", mini 5th
];

export type SplashScreen = {
	/** Path under static/. */
	href: string;
	media: string;
	/** Image size in pixels. */
	width: number;
	height: number;
	orientation: 'portrait' | 'landscape';
	/** Only the night sky, no character: the iPad screens, which iPadOS may stretch. */
	plain: boolean;
};

export const SPLASH_SCREENS: SplashScreen[] = DEVICES.flatMap((device) => {
	const orientations = device.landscape
		? (['portrait', 'landscape'] as const)
		: (['portrait'] as const);
	return orientations.map((orientation) => {
		const portrait = orientation === 'portrait';
		const width = (portrait ? device.width : device.height) * device.ratio;
		const height = (portrait ? device.height : device.width) * device.ratio;
		return {
			href: `/splash/${width}x${height}.jpg`,
			media:
				`(device-width: ${device.width}px) and (device-height: ${device.height}px) and ` +
				`(-webkit-device-pixel-ratio: ${device.ratio}) and (orientation: ${orientation})`,
			width,
			height,
			orientation,
			plain: Boolean(device.landscape)
		};
	});
});
