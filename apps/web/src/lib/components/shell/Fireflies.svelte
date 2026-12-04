<!--
	@component
	Fireflies drifting over the dusk band, drawn on a canvas behind its content. Each one wanders
	slowly and flashes on its own rhythm. With reduced motion, the firefly preference off or the
	tab hidden, they stand still (a single frame is drawn), so nothing moves that the reader
	did not ask for.
-->
<script lang="ts">
	import { preferences } from '#lib/preferences.svelte.ts';

	type Props = {
		/** About one firefly per this many pixels of width. */
		spacing?: number;
		max?: number;
	};

	let { spacing = 64, max = 28 }: Props = $props();

	let canvas: HTMLCanvasElement;

	type Firefly = {
		x: number;
		y: number;
		heading: number;
		speed: number;
		/** Flash cycle in seconds and where in it this firefly starts. */
		period: number;
		offset: number;
		size: number;
	};

	/** A soft glow, drawn once and stamped for every firefly. */
	function sprite(dpr: number) {
		const size = Math.round(28 * dpr);
		const glow = document.createElement('canvas');
		glow.width = glow.height = size;
		const g = glow.getContext('2d')!;
		const r = size / 2;
		const gradient = g.createRadialGradient(r, r, 0, r, r, r);
		gradient.addColorStop(0, 'rgba(240, 255, 180, 1)');
		gradient.addColorStop(0.12, 'rgba(216, 242, 106, 0.95)');
		gradient.addColorStop(0.35, 'rgba(216, 242, 106, 0.28)');
		gradient.addColorStop(1, 'rgba(216, 242, 106, 0)');
		g.fillStyle = gradient;
		g.fillRect(0, 0, size, size);
		return glow;
	}

	/** Brightness over a flash cycle: mostly dark, a quick rise and a slower fade. */
	function flash(t: number, firefly: Firefly) {
		const phase = (((t / firefly.period + firefly.offset) % 1) + 1) % 1;
		if (phase > 0.42) return 0.06;
		const x = phase / 0.42;
		return 0.06 + 0.94 * Math.pow(Math.sin(Math.PI * x), 2);
	}

	$effect(() => {
		const context = canvas.getContext('2d');
		if (!context) return;
		const ctx = context;

		const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
		let dpr = 1;
		let width = 0;
		let height = 0;
		let glow = sprite(1);
		let flies: Firefly[] = [];
		let frame = 0;
		let last = 0;
		const start = performance.now();
		const moving = () => preferences.fireflies && !reduced.matches && !document.hidden;

		function populate() {
			const count = Math.min(max, Math.max(4, Math.round(width / spacing)));
			flies = Array.from({ length: count }, () => ({
				x: Math.random() * width,
				y: height * (0.15 + Math.random() * 0.6),
				heading: Math.random() * Math.PI * 2,
				speed: 4 + Math.random() * 7,
				period: 2.6 + Math.random() * 3.4,
				offset: Math.random(),
				size: 0.65 + Math.random() * 0.55
			}));
		}

		function resize() {
			const box = canvas.getBoundingClientRect();
			dpr = Math.min(window.devicePixelRatio || 1, 2);
			width = box.width;
			height = box.height;
			canvas.width = Math.round(width * dpr);
			canvas.height = Math.round(height * dpr);
			glow = sprite(dpr);
			populate();
			draw((performance.now() - start) / 1000);
		}

		/** Without motion, each firefly holds a fixed brightness instead of sitting mid-flash. */
		const still = (f: Firefly) => 0.3 + 0.7 * ((f.offset * 7.3) % 1);

		function draw(t: number) {
			ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
			ctx.clearRect(0, 0, width, height);
			ctx.globalCompositeOperation = 'lighter';
			for (const f of flies) {
				const size = 28 * f.size;
				ctx.globalAlpha = moving() ? flash(t, f) : still(f);
				ctx.drawImage(glow, f.x - size / 2, f.y - size / 2, size, size);
			}
			ctx.globalAlpha = 1;
			ctx.globalCompositeOperation = 'source-over';
		}

		function step(dt: number) {
			for (const f of flies) {
				f.heading += (Math.random() - 0.5) * 1.6 * dt;
				f.x += Math.cos(f.heading) * f.speed * dt;
				f.y += Math.sin(f.heading) * f.speed * 0.5 * dt;
				// Stay inside the band: turn back at the top and bottom, wrap at the sides.
				if (f.y < height * 0.1 || f.y > height * 0.85) f.heading = -f.heading;
				if (f.x < -20) f.x = width + 20;
				if (f.x > width + 20) f.x = -20;
			}
		}

		function tick(now: number) {
			frame = 0;
			if (!moving()) return;
			// About 30 frames a second is plenty for something this slow.
			if (now - last >= 32) {
				step(Math.min((now - last) / 1000, 0.1));
				last = now;
				draw((now - start) / 1000);
			}
			frame = requestAnimationFrame(tick);
		}

		function play() {
			if (frame || !moving()) return;
			last = performance.now();
			frame = requestAnimationFrame(tick);
		}

		const observer = new ResizeObserver(resize);
		observer.observe(canvas);
		resize();

		// Re-read the preference inside the effect so toggling it starts or stops the motion.
		if (preferences.fireflies) play();

		document.addEventListener('visibilitychange', play);
		reduced.addEventListener('change', play);

		return () => {
			cancelAnimationFrame(frame);
			observer.disconnect();
			document.removeEventListener('visibilitychange', play);
			reduced.removeEventListener('change', play);
		};
	});
</script>

<canvas bind:this={canvas} aria-hidden="true"></canvas>

<style>
	canvas {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		pointer-events: none;
	}
</style>
