/**
 * The thinking mark: a radial field of particles, yellow at rest. While a
 * turn runs, red travels outward from the centre ring by ring, so the
 * motion reads as something radiating rather than a dot blinking.
 */

import type { ReactNode } from "react";

/** Ring radii and how many particles sit on each, centre outwards. */
const RINGS: readonly { readonly r: number; readonly n: number }[] = [
  { r: 0, n: 1 },
  { r: 3.1, n: 6 },
  { r: 5.7, n: 11 },
  { r: 8.2, n: 15 },
];

interface Particle {
  readonly x: number;
  readonly y: number;
  readonly ring: number;
  readonly size: number;
}

const PARTICLES: readonly Particle[] = RINGS.flatMap((ring, index) =>
  Array.from({ length: ring.n }, (_, step) => {
    // Each ring is offset half a step so the field looks scattered rather
    // than spoked, the way the mark does.
    const angle = (step / ring.n) * Math.PI * 2 + (index % 2) * (Math.PI / ring.n);
    return {
      x: 10 + Math.cos(angle) * ring.r,
      y: 10 + Math.sin(angle) * ring.r,
      ring: index,
      // Outer particles run slightly smaller, which is what gives the
      // field its glow towards the middle.
      size: 1.05 - index * 0.13,
    };
  }),
);

export function ParticlePulse({
  running,
  size = 18,
}: {
  readonly running: boolean;
  readonly size?: number;
}): ReactNode {
  return (
    <svg
      className={`particle-pulse ${running ? "running" : ""}`}
      width={size}
      height={size}
      viewBox="0 0 20 20"
      aria-hidden="true"
    >
      {PARTICLES.map((particle, index) => (
        <circle
          key={index}
          className="particle"
          cx={particle.x}
          cy={particle.y}
          r={particle.size}
          style={{ animationDelay: `${particle.ring * 0.14}s` }}
        />
      ))}
    </svg>
  );
}
