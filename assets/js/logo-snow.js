/*
 * GTSofia — seasonal full-screen snowfall
 * ---------------------------------------
 * QUICK ON/OFF: change ENABLE_SITE_SNOW below to false to disable.
 * FULL REMOVAL: remove the logo-snow.js script tag from the HTML pages
 * and delete this file. No other styles or components are required.
 *
 * Snow falls gently across the viewport. There is no logo-specific
 * accumulation, sliding snow cap, or page-wide buildup.
 */
(() => {
  "use strict";

  const ENABLE_SITE_SNOW = true;
  if (!ENABLE_SITE_SNOW) return;

  const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
  if (reduceMotion?.matches) return;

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
    flakes: [],
    spawnCarry: 0,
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
  }

  function spawnFlake(initial = false) {
    const mobile = state.width < 600;
    state.flakes.push({
      x: randomBetween(-10, state.width + 10),
      y: initial ? randomBetween(0, state.height) : -randomBetween(6, 42),
      // Larger flakes are more visible without making the snowfall too dense.
      radius: mobile ? randomBetween(1.35, 2.7) : randomBetween(1.5, 3.2),
      speed: randomBetween(28, 54),
      drift: randomBetween(-13, 13),
      phase: randomBetween(0, Math.PI * 2),
      opacity: randomBetween(0.62, 0.96),
      crystalline: Math.random() < 0.28
    });
  }

  function seedSnow() {
    const count = state.width < 600
      ? 24
      : Math.min(76, Math.max(36, Math.round(state.width / 21)));

    for (let i = 0; i < count; i += 1) {
      spawnFlake(true);
    }
  }

  function drawFlake(flake, alpha) {
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = "rgba(255,255,255,0.96)";
    ctx.fillStyle = "rgba(255,255,255,0.96)";
    ctx.lineWidth = Math.max(0.7, flake.radius * 0.42);
    ctx.lineCap = "round";
    ctx.shadowColor = "rgba(214,235,248,0.72)";
    ctx.shadowBlur = flake.radius * 1.9;

    if (flake.crystalline && flake.radius > 1.7) {
      // A small six-armed snow crystal, mixed with softer round flakes.
      for (let arm = 0; arm < 3; arm += 1) {
        const angle = (Math.PI / 3) * arm;
        const dx = Math.cos(angle) * flake.radius * 1.45;
        const dy = Math.sin(angle) * flake.radius * 1.45;
        ctx.beginPath();
        ctx.moveTo(flake.x - dx, flake.y - dy);
        ctx.lineTo(flake.x + dx, flake.y + dy);
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.arc(flake.x, flake.y, Math.max(0.65, flake.radius * 0.28), 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.beginPath();
      ctx.arc(flake.x, flake.y, flake.radius, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();
  }

  function drawFlakes(delta) {
    for (let i = state.flakes.length - 1; i >= 0; i -= 1) {
      const flake = state.flakes[i];
      flake.phase += delta * 1.8;
      flake.x += (flake.drift + Math.sin(flake.phase) * 5) * delta;
      flake.y += flake.speed * delta;

      const fade = flake.y > state.height - 55
        ? Math.max(0, (state.height - flake.y) / 55)
        : 1;
      drawFlake(flake, flake.opacity * fade);

      if (flake.y > state.height + 12 || fade <= 0) {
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

    ctx.clearRect(0, 0, state.width, state.height);

    const spawnRate = state.width < 600
      ? 2.8
      : Math.min(7.2, Math.max(4.2, state.width / 240));
    state.spawnCarry += delta * spawnRate;
    while (state.spawnCarry >= 1) {
      spawnFlake();
      state.spawnCarry -= 1;
    }

    drawFlakes(delta);
    state.animationFrame = requestAnimationFrame(frame);
  }

  resizeCanvas();
  seedSnow();
  window.addEventListener("resize", resizeCanvas, { passive: true });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) state.lastTime = 0;
  });
  state.animationFrame = requestAnimationFrame(frame);
})();
