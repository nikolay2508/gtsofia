/*
 * GTSofia — seasonal full-screen snow with logo accumulation
 * ---------------------------------------------------------------
 * QUICK ON/OFF: change ENABLE_LOGO_SNOW below to false to disable.
 * FULL REMOVAL: remove the logo-snow.js script tag from the HTML pages
 * and delete this file. No other styles or components are required.
 *
 * Light snowfall covers the visible screen. A separate stream gathers on
 * .nav-logo, periodically slides off in small clumps, then fades away.
 */
(() => {
  "use strict";

  const ENABLE_LOGO_SNOW = true;
  if (!ENABLE_LOGO_SNOW) return;

  const logo = document.querySelector(".nav-logo");
  const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
  if (!logo || reduceMotion?.matches) return;

  const canvas = document.createElement("canvas");
  canvas.setAttribute("aria-hidden", "true");
  canvas.dataset.effect = "gts-site-snow";
  Object.assign(canvas.style, {
    position: "fixed",
    inset: "0",
    width: "100%",
    height: "100%",
    pointerEvents: "none",
    zIndex: "1001"
  });
  document.body.appendChild(canvas);

  const ctx = canvas.getContext("2d", { alpha: true });
  if (!ctx) {
    canvas.remove();
    return;
  }

  const state = {
    width: window.innerWidth,
    height: window.innerHeight,
    dpr: 1,
    logoRect: null,
    columnWidth: 3,
    snowDepth: new Float32Array(0),
    flakes: [],
    chunks: [],
    cycleTime: 0,
    nextAvalanche: randomBetween(17, 22),
    logoSpawnCarry: 0,
    ambientSpawnCarry: 0,
    lastTime: 0,
    animationFrame: 0
  };

  function randomBetween(min, max) {
    return min + Math.random() * (max - min);
  }

  function resizeCanvas() {
    state.width = window.innerWidth;
    state.height = window.innerHeight;
    state.dpr = Math.min(window.devicePixelRatio || 1, 1.75);
    canvas.width = Math.round(state.width * state.dpr);
    canvas.height = Math.round(state.height * state.dpr);
    ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
    refreshLogoBounds(true);
  }

  function refreshLogoBounds(resetSnow = false) {
    const rect = logo.getBoundingClientRect();
    if (!rect.width || !rect.height) return;

    const previousWidth = state.logoRect?.width || 0;
    state.logoRect = {
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height
    };

    if (resetSnow || Math.abs(previousWidth - rect.width) > 2) {
      const columns = Math.max(12, Math.ceil(rect.width / state.columnWidth));
      state.snowDepth = new Float32Array(columns);
      // Preserve the viewport-wide flakes; only discard pieces tied to the logo.
      state.flakes = state.flakes.filter(flake => !flake.targetLogo && !flake.fallingFromChunk);
      state.chunks.length = 0;
      state.cycleTime = 0;
      state.nextAvalanche = randomBetween(17, 22);
    }
  }

  function columnAt(x) {
    const rect = state.logoRect;
    return Math.max(0, Math.min(
      state.snowDepth.length - 1,
      Math.floor((x - rect.left) / state.columnWidth)
    ));
  }

  function surfaceYAt(x) {
    const rect = state.logoRect;
    const index = columnAt(x);
    // The snow rests just over the upper edge of the logo letters.
    return rect.top + 7 - state.snowDepth[index];
  }

  function depositSnow(x, amount) {
    const rect = state.logoRect;
    if (!rect || !state.snowDepth.length) return;

    const center = columnAt(x);
    const spread = [0.28, 0.62, 1, 0.62, 0.28];
    for (let offset = -2; offset <= 2; offset += 1) {
      const index = center + offset;
      if (index < 0 || index >= state.snowDepth.length) continue;
      state.snowDepth[index] = Math.min(
        5.2,
        state.snowDepth[index] + amount * spread[offset + 2]
      );
    }
  }

  // Targeted flakes collect on the logo and build the snow cap.
  function spawnLogoFlake() {
    const rect = state.logoRect;
    if (!rect) return;

    state.flakes.push({
      x: randomBetween(rect.left + 1, rect.left + rect.width - 1),
      y: rect.top - randomBetween(12, 48),
      radius: randomBetween(0.65, 1.45),
      speed: randomBetween(34, 65),
      drift: randomBetween(-8, 8),
      phase: randomBetween(0, Math.PI * 2),
      targetLogo: true
    });
  }

  // Ambient flakes drift over the entire visible viewport and fade at the bottom.
  function spawnAmbientFlake(initial = false) {
    state.flakes.push({
      x: randomBetween(-8, state.width + 8),
      y: initial ? randomBetween(0, state.height) : -randomBetween(4, 38),
      radius: randomBetween(0.55, 1.55),
      speed: randomBetween(30, 58),
      drift: randomBetween(-12, 12),
      phase: randomBetween(0, Math.PI * 2),
      targetLogo: false
    });
  }

  function seedAmbientSnow() {
    // Start with a sparse layer already in view instead of waiting for the screen to fill.
    const count = state.width < 600
      ? 22
      : Math.min(72, Math.max(34, Math.round(state.width / 22)));

    for (let i = 0; i < count; i += 1) {
      spawnAmbientFlake(true);
    }
  }

  function beginAvalanche() {
    const rect = state.logoRect;
    const total = state.snowDepth.reduce((sum, value) => sum + value, 0);
    const average = total / Math.max(1, state.snowDepth.length);

    if (average > 0.45) {
      const sections = [
        [0.02, 0.34],
        [0.31, 0.68],
        [0.65, 0.98]
      ];

      sections.forEach(([start, end], index) => {
        const first = Math.floor(start * state.snowDepth.length);
        const last = Math.max(first + 1, Math.floor(end * state.snowDepth.length));
        const values = Array.from(state.snowDepth.slice(first, last));
        const depth = values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length);
        if (depth < 0.5) return;

        const x = rect.left + first * state.columnWidth;
        const width = Math.min(rect.width - (x - rect.left), (last - first) * state.columnWidth);
        state.chunks.push({
          x: x + width / 2,
          y: rect.top + 7 - depth / 2,
          width: Math.max(18, width),
          height: Math.max(3, depth + 2.5),
          vx: randomBetween(-24, 24),
          vy: randomBetween(16, 36),
          rotation: randomBetween(-0.08, 0.08),
          angularVelocity: randomBetween(-0.45, 0.45),
          age: 0,
          fleckTimer: randomBetween(0, 0.12),
          seed: index
        });
      });
    }

    // Leave only a trace of snow so the next layer starts naturally.
    for (let i = 0; i < state.snowDepth.length; i += 1) {
      state.snowDepth[i] = Math.random() < 0.22 ? randomBetween(0.15, 0.45) : 0;
    }
    state.cycleTime = 0;
    state.nextAvalanche = randomBetween(17, 22);
  }

  function drawSnowCap() {
    const rect = state.logoRect;
    if (!rect || !state.snowDepth.length) return;

    ctx.save();
    ctx.beginPath();
    for (let i = 0; i < state.snowDepth.length; i += 1) {
      const x = rect.left + i * state.columnWidth;
      const depth = state.snowDepth[i];
      const y = rect.top + 7 - depth;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y + Math.sin(i * 1.7) * 0.25);
    }
    ctx.lineTo(rect.left + rect.width, rect.top + 7);
    ctx.lineTo(rect.left, rect.top + 7);
    ctx.closePath();

    const gradient = ctx.createLinearGradient(0, rect.top + 1, 0, rect.top + 9);
    gradient.addColorStop(0, "rgba(255,255,255,0.98)");
    gradient.addColorStop(1, "rgba(224,240,250,0.94)");
    ctx.fillStyle = gradient;
    ctx.shadowColor = "rgba(151, 190, 218, 0.3)";
    ctx.shadowBlur = 4;
    ctx.fill();

    ctx.shadowBlur = 0;
    ctx.strokeStyle = "rgba(255,255,255,0.95)";
    ctx.lineWidth = 0.8;
    ctx.stroke();
    ctx.restore();
  }

  function drawChunks(delta) {
    const gravity = 310;

    for (let i = state.chunks.length - 1; i >= 0; i -= 1) {
      const chunk = state.chunks[i];
      chunk.age += delta;
      chunk.x += chunk.vx * delta;
      chunk.y += chunk.vy * delta;
      chunk.vy += gravity * delta;
      chunk.vx *= Math.pow(0.985, delta * 60);
      chunk.rotation += chunk.angularVelocity * delta;
      chunk.fleckTimer -= delta;

      if (chunk.fleckTimer <= 0 && chunk.age < 1.8) {
        const count = Math.random() < 0.45 ? 2 : 1;
        for (let n = 0; n < count; n += 1) {
          state.flakes.push({
            x: chunk.x + randomBetween(-chunk.width * 0.35, chunk.width * 0.35),
            y: chunk.y + randomBetween(-2, 3),
            radius: randomBetween(0.55, 1.25),
            speed: randomBetween(35, 75),
            drift: randomBetween(-20, 20),
            phase: randomBetween(0, Math.PI * 2),
            fallingFromChunk: true
          });
        }
        chunk.fleckTimer = randomBetween(0.1, 0.22);
      }

      const fade = Math.max(0, Math.min(1, (state.height - 35 - chunk.y) / 85));
      ctx.save();
      ctx.translate(chunk.x, chunk.y);
      ctx.rotate(chunk.rotation);
      ctx.globalAlpha = Math.min(1, fade) * (chunk.age > 4.5 ? Math.max(0, (5.1 - chunk.age) / 0.6) : 1);

      const half = chunk.width / 2;
      const h = chunk.height;
      ctx.beginPath();
      ctx.moveTo(-half, h * 0.3);
      ctx.quadraticCurveTo(-half * 0.82, -h * 0.05, -half * 0.55, h * 0.02);
      ctx.quadraticCurveTo(-half * 0.25, -h * 0.48, -half * 0.02, -h * 0.12);
      ctx.quadraticCurveTo(half * 0.2, -h * 0.42, half * 0.42, h * 0.02);
      ctx.quadraticCurveTo(half * 0.82, -h * 0.04, half, h * 0.3);
      ctx.quadraticCurveTo(half * 0.9, h * 0.72, 0, h * 0.72);
      ctx.quadraticCurveTo(-half * 0.9, h * 0.72, -half, h * 0.3);
      ctx.closePath();
      ctx.fillStyle = "rgba(250,253,255,0.98)";
      ctx.shadowColor = "rgba(180, 207, 226, 0.35)";
      ctx.shadowBlur = 5;
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.strokeStyle = "rgba(218,235,247,0.8)";
      ctx.lineWidth = 0.7;
      ctx.stroke();
      ctx.restore();

      if (chunk.y > state.height + 35 || chunk.age > 5.2) {
        state.chunks.splice(i, 1);
      }
    }
  }

  function drawFlakes(delta) {
    for (let i = state.flakes.length - 1; i >= 0; i -= 1) {
      const flake = state.flakes[i];
      flake.phase += delta * 2.1;
      flake.x += (flake.drift + Math.sin(flake.phase) * 4) * delta;
      flake.y += flake.speed * delta;

      const rect = state.logoRect;
      const overLogo = rect && flake.x >= rect.left && flake.x <= rect.left + rect.width;
      if (flake.targetLogo && !flake.fallingFromChunk && overLogo && flake.y >= surfaceYAt(flake.x)) {
        depositSnow(flake.x, randomBetween(0.38, 0.72));
        state.flakes.splice(i, 1);
        continue;
      }

      const alpha = flake.y > state.height - 50
        ? Math.max(0, (state.height - flake.y) / 50)
        : 0.9;
      ctx.beginPath();
      ctx.arc(flake.x, flake.y, flake.radius, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(255,255,255,${alpha})`;
      ctx.shadowColor = "rgba(214,235,248,0.75)";
      ctx.shadowBlur = 3;
      ctx.fill();
      ctx.shadowBlur = 0;

      if (flake.y > state.height + 8 || alpha <= 0) {
        state.flakes.splice(i, 1);
      }
    }
  }

  function frame(timestamp) {
    if (document.hidden) {
      state.lastTime = timestamp;
      state.animationFrame = requestAnimationFrame(frame);
      return;
    }

    const delta = state.lastTime
      ? Math.min((timestamp - state.lastTime) / 1000, 0.04)
      : 0;
    state.lastTime = timestamp;

    // Keep the snow aligned with the logo if the navbar layout changes.
    refreshLogoBounds(false);
    ctx.clearRect(0, 0, state.width, state.height);

    state.cycleTime += delta;

    // Keep the original logo accumulation while adding a subtle full-screen layer.
    state.logoSpawnCarry += delta * (window.innerWidth < 600 ? 3.2 : 4.4);
    while (state.logoSpawnCarry >= 1) {
      spawnLogoFlake();
      state.logoSpawnCarry -= 1;
    }

    const ambientRate = window.innerWidth < 600
      ? 2.8
      : Math.min(7.2, Math.max(4.2, state.width / 240));
    state.ambientSpawnCarry += delta * ambientRate;
    while (state.ambientSpawnCarry >= 1) {
      spawnAmbientFlake();
      state.ambientSpawnCarry -= 1;
    }

    drawFlakes(delta);
    drawSnowCap();
    drawChunks(delta);

    if (state.cycleTime >= state.nextAvalanche) {
      beginAvalanche();
    }

    state.animationFrame = requestAnimationFrame(frame);
  }

  resizeCanvas();
  seedAmbientSnow();
  window.addEventListener("resize", resizeCanvas, { passive: true });
  window.addEventListener("pageshow", () => refreshLogoBounds(false), { passive: true });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) state.lastTime = 0;
  });
  state.animationFrame = requestAnimationFrame(frame);
})();
