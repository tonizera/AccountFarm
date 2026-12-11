import React, { useId } from 'react';

type Pt = [number, number];

function toPoints(values: number[], w: number, h: number, pad: number): Pt[] {
  if (values.length === 0) return [];
  const max = Math.max(...values);
  const min = Math.min(...values);
  const range = max - min || 1;
  const step = values.length > 1 ? (w - 2 * pad) / (values.length - 1) : 0;
  return values.map((v, i) => [
    pad + i * step,
    max === min ? (max === 0 ? h - pad : h / 2) : h - pad - ((v - min) / range) * (h - 2 * pad)
  ]);
}

const toPath = (pts: Pt[]) =>
  pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(' ');

/** Mini-curva para KPIs. */
export const Sparkline: React.FC<{ values: number[]; color: string }> = ({ values, color }) => {
  if (values.length < 2) return null;
  const pts = toPoints(values, 70, 26, 3);
  return (
    <svg className="ov-spark" viewBox="0 0 70 26" aria-hidden="true">
      <path d={toPath(pts)} fill="none" stroke={color} strokeWidth={1.6} strokeLinecap="round" />
    </svg>
  );
};

/** Anel de progresso (0..1) com rótulo central. */
export const Ring: React.FC<{
  pct: number;
  color: string;
  size?: number;
  stroke?: number;
  label?: string;
  className?: string;
}> = ({ pct, color, size = 64, stroke = 7, label = '', className }) => {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const p = Math.max(0, Math.min(1, pct));
  return (
    <svg className={className} viewBox={`0 0 ${size} ${size}`} width={size} height={size} aria-hidden="true">
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="rgba(0,0,0,.25)" strokeWidth={stroke} />
      <circle
        cx={size / 2}
        cy={size / 2}
        r={r}
        fill="none"
        stroke={color}
        strokeWidth={stroke}
        strokeLinecap="round"
        strokeDasharray={`${c * p} ${c}`}
        transform={`rotate(-90 ${size / 2} ${size / 2})`}
      />
      {label && (
        <text x="50%" y="54%" textAnchor="middle" dominantBaseline="middle" fill="#fff" fontSize={size / 4.2} fontWeight={600}>
          {label}
        </text>
      )}
    </svg>
  );
};

/** Linha com área e brilho (cartão de destaque). */
export const GlowLine: React.FC<{ values: number[]; labels: string[] }> = ({ values, labels }) => {
  const gid = useId().replace(/:/g, '');
  const W = 600;
  const H = 300;
  const base = H - 34;
  const safe = values.length >= 2 ? values : [0, 0];
  const pts = toPoints(safe, W, H * 0.72, 30).map(([x, y]) => [x, y + 36] as Pt);
  const d = toPath(pts);
  const last = pts[pts.length - 1];
  const area = `${d} L${last[0]} ${base} L${pts[0][0]} ${base} Z`;
  const step = labels.length > 1 ? (W - 60) / (labels.length - 1) : 0;
  const every = Math.ceil(labels.length / 8);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <linearGradient id={`ga${gid}`} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor="#ff8a3d" stopOpacity={0.35} />
          <stop offset="1" stopColor="#ff8a3d" stopOpacity={0} />
        </linearGradient>
      </defs>
      {[0, 1, 2, 3].map((i) => (
        <line key={i} x1={30} x2={W - 30} y1={70 + i * 55} y2={70 + i * 55} stroke="rgba(255,200,160,.07)" />
      ))}
      <path d={area} fill={`url(#ga${gid})`} />
      <path d={d} fill="none" stroke="#ffb27a" strokeWidth={2.5} strokeLinecap="round" style={{ filter: 'drop-shadow(0 0 6px #ff8a3d)' }} />
      <circle cx={last[0]} cy={last[1]} r={5} fill="#fff3ea" stroke="#ff8a3d" strokeWidth={3} />
      {labels.map((l, i) =>
        i % every === 0 || i === labels.length - 1 ? (
          <text key={i} x={30 + i * step} y={H - 10} fill="rgba(251,232,218,.4)" fontSize={11} textAnchor="middle">
            {l}
          </text>
        ) : null
      )}
    </svg>
  );
};
