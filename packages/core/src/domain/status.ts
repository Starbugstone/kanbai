import { STATUSES, type Status } from './types.js';

/** Status of a task in a sprint: a task status, or `not-planned` for a task added during the sprint. */
export type SprintTaskStatus = Status | 'not-planned';

/** Display names, as written in the UI, the CLI and generated comments. */
export const STATUS_DISPLAY_NAMES: Readonly<Record<SprintTaskStatus, string>> = {
  todo: 'To do',
  'in-progress': 'In progress',
  done: 'Done',
  abandoned: 'Abandoned',
  'not-planned': 'Not planned',
};

/** Display name of a status: `To do`, `In progress`, `Done`, `Abandoned` or `Not planned`. */
export function statusDisplayName(status: SprintTaskStatus): string {
  return STATUS_DISPLAY_NAMES[status];
}

const STATUS_BY_DISPLAY_NAME = new Map(
  [...STATUSES, 'not-planned' as const].map((status) => [STATUS_DISPLAY_NAMES[status], status]),
);

/** Status of a display name, exact match. Null for any other text. */
export function parseStatusDisplayName(text: string): SprintTaskStatus | null {
  return STATUS_BY_DISPLAY_NAME.get(text) ?? null;
}
