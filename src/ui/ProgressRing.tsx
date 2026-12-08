import { t, useLocale } from '../lib/i18n';
import './ProgressRing.css';

export interface ProgressRingProps {
  /** Diameter in px. Default 32 (WinUI default). */
  size?: number;
  /** Accessible name. Default '진행 중'. Not rendered visibly. */
  label?: string;
}

/** Indeterminate WinUI ProgressRing in the accent colour. */
export function ProgressRing({ size = 32, label = t("진행 중") }: ProgressRingProps) {
  useLocale();
  const strokeWidth = size < 32 ? 2 : size < 44 ? 3 : 4;
  const center = size / 2;
  return (
    <span role="progressbar" aria-label={label} className="pb-progress-ring" style={{ width: size, height: size }}>
      <svg className="pb-progress-ring__svg" width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <circle
          className="pb-progress-ring__arc"
          cx={center}
          cy={center}
          r={center - strokeWidth / 2}
          strokeWidth={strokeWidth}
          pathLength={100}
        />
      </svg>
    </span>
  );
}
