/** Tones of `AppPill`. The tints are the v1 pill colors (types, priorities, statuses…). */
export type PillTone =
  | 'neutral'
  | 'accent'
  | 'success'
  | 'danger'
  | 'warning'
  | 'blue'
  | 'orange'
  | 'violet'
  | 'magenta'
  | 'aqua'
  | 'yellow';

/** Background and text classes of each tone, shared by `AppPill` and the pill-shaped selects. */
export const PILL_TONES: Record<PillTone, string> = {
  neutral: 'bg-surface-hover text-text-secondary',
  accent: 'bg-accent-soft text-accent-text',
  success: 'bg-success-soft text-success-text',
  danger: 'bg-danger-soft text-danger-text',
  warning: 'bg-warning-soft text-warning-text',
  blue: 'bg-tint-blue-bg text-tint-blue-fg',
  orange: 'bg-tint-orange-bg text-tint-orange-fg',
  violet: 'bg-tint-violet-bg text-tint-violet-fg',
  magenta: 'bg-tint-magenta-bg text-tint-magenta-fg',
  aqua: 'bg-tint-aqua-bg text-tint-aqua-fg',
  yellow: 'bg-tint-yellow-bg text-tint-yellow-fg',
};

/** A select drawn as a pill that fits its value, with a chevron that shows it can be changed. */
export const PILL_SELECT =
  'cursor-pointer appearance-none rounded-full border border-transparent py-0 pr-5 pl-2 text-[11px] leading-4.5 font-medium [field-sizing:content] outline-offset-1 hover:border-border-strong focus-visible:outline-2 focus-visible:outline-accent disabled:cursor-not-allowed';
/** A filter of the filters bar (a drop-down or a toggle button), lit while it filters. */
export function filterPillClass(active: boolean): string {
  return [
    'inline-flex min-h-7 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium select-none',
    active
      ? 'border-accent bg-accent-soft text-accent-text'
      : 'border-border-strong bg-surface text-text-secondary hover:bg-surface-hover',
  ].join(' ');
}
/** The chevron of a pill select, absolutely placed in a `group relative` wrapper. */
export const PILL_CHEVRON =
  'pointer-events-none absolute right-1.5 opacity-50 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100';
