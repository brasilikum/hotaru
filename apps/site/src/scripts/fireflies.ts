// Fireflies over the night walk: one fixed canvas behind the page, a few dozen to ~140 lights
// depending on the screen. Each light wanders on a slow curve and blinks on its own rhythm.
// Night only: by day the canvas is hidden and the loop stops. With reduced motion, one still
// frame is drawn and nothing moves.

type Fly = {
	x: number;
	y: number;
	heading: number;
	turn: number;
	speed: number;
	size: number;
	phase: number;
	period: number;
};

const canvas = document.querySelector<HTMLCanvasElement>('canvas.fireflies');
const context = canvas?.getContext('2d');

if (canvas && context) {
	const reduced = matchMedia('(prefers-reduced-motion: reduce)');
	const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
	let flies: Fly[] = [];
	let width = 0;
	let height = 0;
	let frame = 0;
	let last = 0;

	// One pre-rendered glow, stamped for every firefly: far cheaper than a gradient per light.
	const sprite = document.createElement('canvas');
	const spriteSize = 48;
	sprite.width = sprite.height = spriteSize;
	const spriteContext = sprite.getContext('2d');
	if (spriteContext) {
		const glow = spriteContext.createRadialGradient(24, 24, 0, 24, 24, 24);
		glow.addColorStop(0, 'rgb(244 255 200 / 1)');
		glow.addColorStop(0.12, 'rgb(236 250 160 / 0.95)');
		glow.addColorStop(0.3, 'rgb(216 242 106 / 0.35)');
		glow.addColorStop(1, 'rgb(216 242 106 / 0)');
		spriteContext.fillStyle = glow;
		spriteContext.fillRect(0, 0, spriteSize, spriteSize);
	}

	const isNight = () => document.documentElement.dataset.theme !== 'day';

	function populate() {
		width = window.innerWidth;
		height = window.innerHeight;
		canvas!.width = Math.round(width * dpr);
		canvas!.height = Math.round(height * dpr);
		context!.setTransform(dpr, 0, 0, dpr, 0, 0);
		const count = Math.max(24, Math.min(140, Math.round((width * height) / 11000)));
		flies = Array.from({ length: count }, () => ({
			x: Math.random() * width,
			y: Math.random() * height,
			heading: Math.random() * Math.PI * 2,
			turn: (Math.random() - 0.5) * 0.6,
			speed: 6 + Math.random() * 14,
			size: 9 + Math.random() * 13,
			phase: Math.random() * Math.PI * 2,
			period: 2.4 + Math.random() * 3.6
		}));
	}

	function draw(time: number) {
		context!.clearRect(0, 0, width, height);
		for (const fly of flies) {
			// Blink: mostly a soft glow, now and then a bright pulse.
			const wave = Math.sin((time / 1000 / fly.period) * Math.PI * 2 + fly.phase);
			const alpha = 0.18 + 0.82 * Math.max(0, wave) ** 3;
			context!.globalAlpha = alpha;
			const size = fly.size * (0.8 + 0.2 * alpha);
			context!.drawImage(sprite, fly.x - size / 2, fly.y - size / 2, size, size);
		}
		context!.globalAlpha = 1;
	}

	function step(time: number) {
		const dt = Math.min(0.05, (time - last) / 1000 || 0);
		last = time;
		for (const fly of flies) {
			fly.turn += (Math.random() - 0.5) * 0.9 * dt;
			fly.turn = Math.max(-0.7, Math.min(0.7, fly.turn));
			fly.heading += fly.turn * dt;
			fly.x += Math.cos(fly.heading) * fly.speed * dt;
			fly.y += Math.sin(fly.heading) * fly.speed * dt - 2 * dt;
			if (fly.x < -20) fly.x = width + 20;
			if (fly.x > width + 20) fly.x = -20;
			if (fly.y < -20) fly.y = height + 20;
			if (fly.y > height + 20) fly.y = -20;
		}
		draw(time);
		frame = requestAnimationFrame(step);
	}

	function start() {
		cancelAnimationFrame(frame);
		if (!isNight()) {
			context!.clearRect(0, 0, width, height);
			return;
		}
		if (reduced.matches || document.hidden) {
			draw(1200);
			return;
		}
		last = performance.now();
		frame = requestAnimationFrame(step);
	}

	populate();
	start();

	let resizeTimer = 0;
	window.addEventListener('resize', () => {
		clearTimeout(resizeTimer);
		resizeTimer = window.setTimeout(() => {
			populate();
			start();
		}, 150);
	});
	document.addEventListener('visibilitychange', start);
	reduced.addEventListener('change', start);
	new MutationObserver(start).observe(document.documentElement, {
		attributes: true,
		attributeFilter: ['data-theme']
	});
}
