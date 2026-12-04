<!--
	@component
	Small white butterflies over the grass in the day band, the daytime counterpart of the
	fireflies. A few of them wander slowly and flutter, and they keep clear of the mark. With
	reduced motion, the motion preference off or the tab hidden, they stand still (a single frame
	is drawn), so nothing moves that the reader did not ask for.
-->
<script lang="ts">
	import { preferences } from '#lib/preferences.svelte.ts';

	type Props = {
		/** About one butterfly per this many pixels of width. */
		spacing?: number;
		max?: number;
	};

	let { spacing = 200, max = 7 }: Props = $props();

	let canvas: HTMLCanvasElement;

	/** Closer than this (in px) and two butterflies drift apart. */
	const APART = 24;

	type Butterfly = {
		x: number;
		y: number;
		heading: number;
		speed: number;
		/** Wing beats per second (radians) and where in the beat this one starts. */
		rate: number;
		phase: number;
		size: number;
	};

	$effect(() => {
		const context = canvas.getContext('2d');
		if (!context) return;
		const ctx = context;
		const band = canvas.parentElement!;

		const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
		let dpr = 1;
		let width = 0;
		let height = 0;
		/**
		 * The stretch of the band the mark (and the tagline on the sign-in sky) covers, with some
		 * air; nobody lands on the name.
		 */
		let keep = { from: 0, to: 0 };
		let ink = '#24305a';
		let flies: Butterfly[] = [];
		let frame = 0;
		let last = 0;
		const moving = () => preferences.fireflies && !reduced.matches && !document.hidden;

		/** Moves an x out of the mark's stretch, to whichever side is nearer. */
		const clear = (x: number) => {
			if (x < keep.from || x > keep.to) return x;
			return x - keep.from < keep.to - x ? keep.from - 4 : keep.to + 4;
		};

		function measure() {
			const box = canvas.getBoundingClientRect();
			const marks = [...band.querySelectorAll<HTMLElement>('.mark, p')]
				.map((mark) => mark.getBoundingClientRect())
				.filter((rect) => rect.width > 0);
			keep = marks.length
				? {
						from: Math.min(...marks.map((rect) => rect.left)) - box.left - 24,
						to: Math.max(...marks.map((rect) => rect.right)) - box.left + 24
					}
				: { from: 0, to: 0 };
			ink = getComputedStyle(band).getPropertyValue('--creature-ink').trim() || ink;
		}

		function populate() {
			const count = Math.min(max, Math.max(2, Math.round(width / spacing)));
			const scale = Math.min(1.5, Math.max(0.8, height / 72));
			flies = [];
			for (let i = 0; i < count; i++) {
				// A few tries for a spot away from the others, so each reads as one butterfly.
				let x = 0;
				for (let attempt = 0; attempt < 12; attempt++) {
					x = clear(Math.random() * width);
					if (flies.every((other) => Math.abs(other.x - x) > APART * 2)) break;
				}
				flies.push({
					x,
					y: height * (0.32 + Math.random() * 0.3),
					heading: Math.random() * Math.PI * 2,
					speed: 10 + Math.random() * 8,
					rate: 7 + Math.random() * 3,
					phase: Math.random() * Math.PI * 2,
					size: (0.85 + Math.random() * 0.3) * scale
				});
			}
		}

		function resize() {
			const box = canvas.getBoundingClientRect();
			dpr = Math.min(window.devicePixelRatio || 1, 2);
			width = box.width;
			height = box.height;
			canvas.width = Math.round(width * dpr);
			canvas.height = Math.round(height * dpr);
			measure();
			populate();
			draw(performance.now() / 1000);
		}

		/** One butterfly from above: two wings a side, white with a dark edge and a wingtip spot. */
		function butterfly(b: Butterfly, t: number) {
			// Open to closed and back; without motion, the wings rest mostly open.
			const open = moving() ? Math.abs(Math.cos(t * b.rate + b.phase)) : 0.8;
			const s = 5 * b.size;
			ctx.save();
			ctx.translate(b.x, b.y);
			ctx.rotate(Math.sin(b.heading) * 0.25);
			for (const side of [-1, 1]) {
				ctx.save();
				ctx.scale(side * (0.2 + 0.8 * open), 1);
				ctx.beginPath();
				ctx.ellipse(s * 0.9, -s * 0.35, s, s * 0.8, -0.35, 0, Math.PI * 2);
				ctx.ellipse(s * 0.7, s * 0.55, s * 0.7, s * 0.55, 0.4, 0, Math.PI * 2);
				ctx.fillStyle = '#ffffff';
				ctx.fill();
				ctx.lineWidth = 0.9;
				ctx.strokeStyle = ink;
				ctx.globalAlpha = 0.75;
				ctx.stroke();
				ctx.globalAlpha = 1;
				ctx.beginPath();
				ctx.arc(s * 1.45, -s * 0.75, s * 0.22, 0, Math.PI * 2);
				ctx.fillStyle = ink;
				ctx.fill();
				ctx.restore();
			}
			ctx.beginPath();
			ctx.ellipse(0, 0, s * 0.18, s * 0.9, 0, 0, Math.PI * 2);
			ctx.fillStyle = ink;
			ctx.fill();
			ctx.restore();
		}

		function draw(t: number) {
			ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
			ctx.clearRect(0, 0, width, height);
			for (const b of flies) butterfly(b, t);
		}

		function step(t: number, dt: number) {
			for (const b of flies) {
				b.heading += (Math.random() - 0.5) * 2.4 * dt;
				b.x += Math.cos(b.heading) * b.speed * dt;
				// A little bob on top of the wandering, as butterflies rise and dip with each beat.
				b.y += (Math.sin(b.heading) * b.speed * 0.4 + Math.sin(t * 3 + b.phase) * 6) * dt;
				// Stay inside the band: turn back at the top and above the grass, wrap at the sides.
				if (b.y < height * 0.3) b.heading = Math.abs(b.heading);
				if (b.y > height * 0.66) b.heading = -Math.abs(b.heading);
				if (b.x < -20) b.x = width + 20;
				if (b.x > width + 20) b.x = -20;
				// Drift apart from a neighbor that comes too close.
				for (const other of flies) {
					if (other === b) continue;
					const dx = b.x - other.x;
					const dy = b.y - other.y;
					if (Math.abs(dx) < APART && Math.abs(dy) < APART) b.x += Math.sign(dx || 1) * 20 * dt;
				}
				// Turn away from the mark before reaching it.
				if (b.x > keep.from && b.x < keep.to)
					b.heading = b.x - keep.from < keep.to - b.x ? Math.PI : 0;
			}
		}

		function tick(now: number) {
			frame = 0;
			if (!moving()) return;
			// About 30 frames a second is plenty for something this slow.
			if (now - last >= 32) {
				step(now / 1000, Math.min((now - last) / 1000, 0.1));
				last = now;
				draw(now / 1000);
			}
			frame = requestAnimationFrame(tick);
		}

		function play() {
			if (frame || !moving()) {
				// Stopped by a setting: hold still, wings open.
				if (!moving()) draw(performance.now() / 1000);
				return;
			}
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
