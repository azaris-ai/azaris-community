"use client";

// Flowing plexus sphere. Many small particles drift tangentially along a sphere
// surface, each leaving a short motion streak; thin lines connect only very
// close neighbours, creating sparse irregular webbing rather than dense mesh.
// Under Reduce Motion nothing drifts, spins or breathes: the sphere is drawn
// once per state, and each state is a pose of its own (orbStillPose).

import { useEffect, useRef } from "react";

import { usePrefersReducedMotion } from "@/app/_hooks/use-prefers-reduced-motion";

export interface OrbPalette {
  core: string;
  mid: string;
  deep: string;
  accent: string;
  amber: string;
  line?: string;
}

export const ORB_BLUE: OrbPalette = {
  core: "#ffffff",
  mid: "#e8f4ff",
  deep: "#aee6ff",
  line: "#ffffff",
  accent: "#ffffff",
  amber: "#ffb347",
};

export type AzarisState = "idle" | "thinking" | "talking";

interface Particle {
  x: number; y: number; z: number;
  prevX: number; prevY: number; prevZ: number;
  tx: number; ty: number; tz: number;
  speed: number;
  shellR: number;
  wobbleSeed: number;
  wobbleFreq: number;
  sz: number;
  bright: number;
  sx: number; sy: number; depth: number; scale: number;
  psx: number; psy: number; pdepth: number;
  rx: number; ry: number; rz: number;
}

/**
 * The orb held still (Reduce Motion). The states still have to read apart
 * with nothing moving, so each is a pose: a bare sphere at idle, a soft core
 * while the agent thinks, and a swollen sphere with a bright core while it
 * talks — the talking core without the pulse that follows the voice.
 */
export function orbStillPose(state: AzarisState): { scale: number; coreBoost: number } {
  if (state === "talking") return { scale: 1.08, coreBoost: 0.7 };
  if (state === "thinking") return { scale: 1.04, coreBoost: 0.25 };
  return { scale: 1, coreBoost: 0 };
}

export function hexA(hex: string, a: number): string {
  const h = hex.replace("#", "");
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return `rgba(${r},${g},${b},${Math.max(0, Math.min(1, a))})`;
}

export function AzarisOrb({
  state = "idle",
  size = 520,
  particleCount = 1400,
  intensity = 70,
  hue = ORB_BLUE,
  audioLevel = 0,
  connectDistance = 0.14,
  maxConnections = 2,
  showLines = true,
}: {
  state?: AzarisState;
  size?: number;
  particleCount?: number;
  intensity?: number;
  hue?: OrbPalette;
  audioLevel?: number;
  connectDistance?: number;
  maxConnections?: number;
  showLines?: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stateRef = useRef(state);
  const audioRef = useRef(audioLevel);
  const intensityRef = useRef(intensity);
  const hueRef = useRef(hue);
  const still = usePrefersReducedMotion();
  // Set while the orb is held still: repaints the pose for the current state.
  const paintStillRef = useRef<(() => void) | null>(null);

  useEffect(() => { stateRef.current = state; }, [state]);
  useEffect(() => { audioRef.current = audioLevel; }, [audioLevel]);
  useEffect(() => { intensityRef.current = intensity; }, [intensity]);
  useEffect(() => { hueRef.current = hue; }, [hue]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = size * dpr;
    canvas.height = size * dpr;
    canvas.style.width = size + "px";
    canvas.style.height = size + "px";
    ctx.scale(dpr, dpr);

    const cx = size / 2;
    const cy = size / 2;
    const baseR = size * 0.34;

    // Particles distributed randomly on a unit sphere with drift trajectories:
    // each has a tangential velocity that flows along the sphere surface.
    const particles: Particle[] = [];
    for (let i = 0; i < particleCount; i++) {
      const u = Math.random() * 2 - 1;
      const th = Math.random() * Math.PI * 2;
      const r = Math.sqrt(1 - u * u);
      const px = Math.cos(th) * r;
      const py = u;
      const pz = Math.sin(th) * r;

      // tangent velocity — random axis projected perpendicular to radial
      let tx = Math.random() * 2 - 1;
      let ty = Math.random() * 2 - 1;
      let tz = Math.random() * 2 - 1;
      const dot = tx * px + ty * py + tz * pz;
      tx -= dot * px; ty -= dot * py; tz -= dot * pz;
      const tmag = Math.sqrt(tx * tx + ty * ty + tz * tz) || 1;
      tx /= tmag; ty /= tmag; tz /= tmag;

      const shellR = 0.9 + Math.random() * 0.2;

      particles.push({
        x: px * shellR, y: py * shellR, z: pz * shellR,
        prevX: px * shellR, prevY: py * shellR, prevZ: pz * shellR,
        tx, ty, tz,
        speed: 0.004 + Math.random() * 0.018,
        shellR,
        wobbleSeed: Math.random() * 1000,
        wobbleFreq: 0.5 + Math.random() * 2,
        sz: 0.5 + Math.random() * 0.9,
        bright: 0.5 + Math.random() * 0.5,
        sx: 0, sy: 0, depth: 0, scale: 0,
        psx: 0, psy: 0, pdepth: 0,
        rx: 0, ry: 0, rz: 0,
      });
    }

    let rafId = 0;
    let lastNow = performance.now();
    const t0 = lastNow;

    let frame = 0;
    function render(now: number) {
      // Idle: draw every other frame. dt accumulates across the skipped one,
      // so the motion is unchanged — only the draw cost halves. Thinking and
      // talking keep the full rate.
      if (stateRef.current === "idle" && ++frame % 2 === 1) {
        rafId = requestAnimationFrame(render);
        return;
      }
      const dt = Math.min(0.05, (now - lastNow) / 1000);
      lastNow = now;
      paint((now - t0) / 1000, dt, false);
      rafId = requestAnimationFrame(render);
    }

    // One frame. Held still, time stands at zero and nothing integrates, so
    // there is no spin, drift, streak or breath: only the state's pose.
    function paint(t: number, dt: number, held: boolean) {
      if (!ctx) return;
      const st = stateRef.current;
      const pose = held ? orbStillPose(st) : null;
      const audio = held ? 0 : audioRef.current;
      const intensityMul = Math.max(0.1, intensityRef.current / 70);
      const Hraw = hueRef.current || ORB_BLUE;
      const H = {
        core: Hraw.core || "#ffffff",
        mid: Hraw.mid || Hraw.core || "#e8f4ff",
        deep: Hraw.deep || Hraw.mid || "#aee6ff",
        accent: Hraw.accent || Hraw.core || "#ffffff",
        line: Hraw.line || Hraw.accent || Hraw.core || "#ffffff",
        amber: Hraw.amber || "#ffb347",
      };

      // State-driven params
      let flowMul: number, rotSpeed: number, breatheAmp: number,
        breatheFreq: number, coreBoost: number, shellNoise: number,
        wobbleMul: number;
      if (st === "thinking") {
        // chaotic — higher flow, more radial noise
        flowMul = 1.4; rotSpeed = 0.3; breatheAmp = 0.06; breatheFreq = 1.1;
        coreBoost = 0; shellNoise = 0.12; wobbleMul = 2.2;
      } else if (st === "talking") {
        flowMul = 0.8 + audio * 0.5; rotSpeed = 0.18;
        breatheAmp = 0.07 * intensityMul + audio * 0.05; breatheFreq = 0.9;
        coreBoost = 0.4 + audio * 0.6; shellNoise = 0.04 + audio * 0.04;
        wobbleMul = 0.9 + audio * 0.6;
      } else {
        flowMul = 0.5 * intensityMul; rotSpeed = 0.12;
        breatheAmp = 0.04 * intensityMul; breatheFreq = 0.55;
        coreBoost = 0; shellNoise = 0.03; wobbleMul = 0.7;
      }
      if (pose) coreBoost = pose.coreBoost;

      ctx.clearRect(0, 0, size, size);

      // Halo
      const breathe = pose ? pose.scale : 1 + Math.sin(t * breatheFreq * Math.PI) * breatheAmp;
      const haloR = Math.max(1, baseR * 2.0 * breathe);
      const hg = ctx.createRadialGradient(cx, cy, baseR * 0.2, cx, cy, haloR);
      hg.addColorStop(0, hexA(H.deep, 0.1 + coreBoost * 0.25));
      hg.addColorStop(0.5, hexA(H.deep, 0.03));
      hg.addColorStop(1, hexA(H.deep, 0));
      ctx.fillStyle = hg;
      ctx.beginPath();
      ctx.arc(cx, cy, haloR, 0, Math.PI * 2);
      ctx.fill();

      // Whole-sphere rotation
      const yaw = t * rotSpeed;
      const pitch = Math.sin(t * 0.23) * 0.3;
      const cY = Math.cos(yaw), sY = Math.sin(yaw);
      const cP = Math.cos(pitch), sP = Math.sin(pitch);

      // Integrate tangent velocities
      for (let i = 0; i < particles.length; i++) {
        const p = particles[i];
        p.prevX = p.x; p.prevY = p.y; p.prevZ = p.z;

        const step = p.speed * flowMul * dt * 30;
        p.x += p.tx * step;
        p.y += p.ty * step;
        p.z += p.tz * step;

        // wobble the tangent around the radial axis (Rodrigues rotation) so
        // particles don't travel great circles forever
        const w = wobbleMul * dt * 1.2;
        const wAng = Math.sin(t * p.wobbleFreq + p.wobbleSeed) * w;
        const cW = Math.cos(wAng), sW = Math.sin(wAng);
        const mag = Math.sqrt(p.x * p.x + p.y * p.y + p.z * p.z) || 1;
        const kx = p.x / mag, ky = p.y / mag, kz = p.z / mag;
        const kdotv = kx * p.tx + ky * p.ty + kz * p.tz;
        const crossX = ky * p.tz - kz * p.ty;
        const crossY = kz * p.tx - kx * p.tz;
        const crossZ = kx * p.ty - ky * p.tx;
        const oneC = 1 - cW;
        const ntx = p.tx * cW + crossX * sW + kx * kdotv * oneC;
        const nty = p.ty * cW + crossY * sW + ky * kdotv * oneC;
        const ntz = p.tz * cW + crossZ * sW + kz * kdotv * oneC;
        p.tx = ntx; p.ty = nty; p.tz = ntz;

        // gentle pull toward own shell radius + per-particle shell noise
        const shellTarget = p.shellR + Math.sin(t * 0.8 + p.wobbleSeed) * shellNoise;
        const pullRate = 2.0 * dt;
        const newMag = mag + (shellTarget - mag) * pullRate;
        const s = newMag / mag;
        p.x *= s; p.y *= s; p.z *= s;

        // re-project the tangent onto the sphere surface to avoid drift
        const mag2 = Math.sqrt(p.x * p.x + p.y * p.y + p.z * p.z) || 1;
        const rx = p.x / mag2, ry = p.y / mag2, rz = p.z / mag2;
        const rdotT = rx * p.tx + ry * p.ty + rz * p.tz;
        p.tx -= rdotT * rx; p.ty -= rdotT * ry; p.tz -= rdotT * rz;
        const tmag2 = Math.sqrt(p.tx * p.tx + p.ty * p.ty + p.tz * p.tz) || 1;
        p.tx /= tmag2; p.ty /= tmag2; p.tz /= tmag2;
      }

      // Project particles (and their prev positions)
      for (let i = 0; i < particles.length; i++) {
        const p = particles[i];
        const brMul = breathe;
        {
          const x = p.x * brMul, y = p.y * brMul, z = p.z * brMul;
          const x1 = x * cY + z * sY;
          const z1 = -x * sY + z * cY;
          const y1 = y * cP - z1 * sP;
          const z2 = y * sP + z1 * cP;
          const persp = 1 / (2 - z2 * 0.5);
          p.sx = cx + x1 * baseR * persp * 2;
          p.sy = cy + y1 * baseR * persp * 2;
          p.depth = z2;
          p.scale = persp;
          p.rx = x1; p.ry = y1; p.rz = z2;
        }
        {
          const x = p.prevX * brMul, y = p.prevY * brMul, z = p.prevZ * brMul;
          const x1 = x * cY + z * sY;
          const z1 = -x * sY + z * cY;
          const y1 = y * cP - z1 * sP;
          const z2 = y * sP + z1 * cP;
          const persp = 1 / (2 - z2 * 0.5);
          p.psx = cx + x1 * baseR * persp * 2;
          p.psy = cy + y1 * baseR * persp * 2;
          p.pdepth = z2;
        }
      }

      // Neighbour lines (sparse, only very close pairs; spatial hash for perf)
      if (showLines) {
        ctx.lineWidth = 0.6;
        const d2max = connectDistance * connectDistance;
        const gridN = 12;
        const grid = new Map<string, number[]>();
        for (let i = 0; i < particles.length; i++) {
          const p = particles[i];
          const gx = Math.floor(((p.rx + 1.5) * gridN) / 3);
          const gy = Math.floor(((p.ry + 1.5) * gridN) / 3);
          const gz = Math.floor(((p.rz + 1.5) * gridN) / 3);
          const key = gx + "," + gy + "," + gz;
          let bucket = grid.get(key);
          if (!bucket) {
            bucket = [];
            grid.set(key, bucket);
          }
          bucket.push(i);
        }
        const conns = new Int8Array(particles.length);

        for (let i = 0; i < particles.length; i++) {
          if (conns[i] >= maxConnections) continue;
          const a = particles[i];
          const gx = Math.floor(((a.rx + 1.5) * gridN) / 3);
          const gy = Math.floor(((a.ry + 1.5) * gridN) / 3);
          const gz = Math.floor(((a.rz + 1.5) * gridN) / 3);
          for (let dx = -1; dx <= 1; dx++) {
            for (let dy = -1; dy <= 1; dy++) {
              for (let dz = -1; dz <= 1; dz++) {
                const bucket = grid.get(gx + dx + "," + (gy + dy) + "," + (gz + dz));
                if (!bucket) continue;
                for (const j of bucket) {
                  if (j <= i) continue;
                  if (conns[j] >= maxConnections) continue;
                  const b = particles[j];
                  const ex = a.rx - b.rx, ey = a.ry - b.ry, ez = a.rz - b.rz;
                  const d2 = ex * ex + ey * ey + ez * ez;
                  if (d2 < d2max) {
                    const d = Math.sqrt(d2);
                    const closeness = 1 - d / connectDistance;
                    const depth01 = ((a.depth + b.depth) / 2 + 1) / 2;
                    const alpha = closeness * closeness * 0.65 * (0.25 + depth01 * 0.75);
                    if (alpha > 0.02) {
                      ctx.strokeStyle = hexA(H.line, alpha);
                      ctx.beginPath();
                      ctx.moveTo(a.sx, a.sy);
                      ctx.lineTo(b.sx, b.sy);
                      ctx.stroke();
                      conns[i]++; conns[j]++;
                      if (conns[i] >= maxConnections) break;
                    }
                  }
                }
                if (conns[i] >= maxConnections) break;
              }
              if (conns[i] >= maxConnections) break;
            }
            if (conns[i] >= maxConnections) break;
          }
        }
      }

      // Motion streaks (prev→current)
      ctx.lineCap = "round";
      for (let i = 0; i < particles.length; i++) {
        const p = particles[i];
        const depth01 = (p.depth + 1) / 2;
        const alpha = Math.max(0, 0.25 + depth01 * 0.55) * p.bright;
        const dx = p.sx - p.psx, dy = p.sy - p.psy;
        const streakLen = Math.sqrt(dx * dx + dy * dy);
        if (streakLen > 0.8) {
          ctx.strokeStyle = hexA(depth01 > 0.5 ? H.accent : H.mid, alpha * 0.8);
          ctx.lineWidth = Math.max(0.4, p.sz * p.scale * 0.7);
          ctx.beginPath();
          ctx.moveTo(p.psx, p.psy);
          ctx.lineTo(p.sx, p.sy);
          ctx.stroke();
        }
      }

      // Particle heads
      for (let i = 0; i < particles.length; i++) {
        const p = particles[i];
        const depth01 = (p.depth + 1) / 2;
        const alpha = Math.max(0, 0.45 + depth01 * 0.55) * p.bright;
        const sz = Math.max(0.25, p.sz * (0.5 + depth01 * 0.9) * p.scale);
        ctx.fillStyle = hexA(depth01 > 0.6 ? H.accent : H.mid, alpha);
        ctx.beginPath();
        ctx.arc(p.sx, p.sy, sz, 0, Math.PI * 2);
        ctx.fill();
      }

      // Core flash during talking
      if (coreBoost > 0.02) {
        const coreR = Math.max(1, baseR * (0.12 + coreBoost * 0.22));
        const cg = ctx.createRadialGradient(cx, cy, 0, cx, cy, coreR);
        cg.addColorStop(0, hexA(H.accent, 0.7 * coreBoost));
        cg.addColorStop(0.4, hexA(H.core, 0.3 * coreBoost));
        cg.addColorStop(1, hexA(H.mid, 0));
        ctx.fillStyle = cg;
        ctx.beginPath();
        ctx.arc(cx, cy, coreR, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    if (still) {
      paintStillRef.current = () => paint(0, 0, true);
      paintStillRef.current();
      return () => {
        paintStillRef.current = null;
      };
    }

    // Speak leaves this canvas on screen for as long as the page is open, so
    // an idle orb draws at half rate and a hidden tab draws not at all —
    // ~1400 particles a frame is a laptop battery cost nobody is watching.
    const onVisibility = () => {
      if (document.hidden) {
        if (rafId) cancelAnimationFrame(rafId);
        rafId = 0;
      } else if (!rafId) {
        rafId = requestAnimationFrame(render);
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    rafId = requestAnimationFrame(render);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      cancelAnimationFrame(rafId);
    };
  }, [size, particleCount, connectDistance, maxConnections, showLines, still]);

  // Held still, a new state (or palette) is a new pose, drawn once.
  useEffect(() => {
    paintStillRef.current?.();
  }, [state, hue]);

  return <canvas ref={canvasRef} style={{ width: size, height: size }} />;
}
