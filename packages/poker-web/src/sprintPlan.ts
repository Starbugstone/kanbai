import type { SprintBoard, SprintRow } from '@kanbai/poker-server/protocol';
import { otherSprintBlocker, selectionBlockers } from '@kanbai/sprint-planning';

/** `resume` finishes a start from this room that stopped half way. */
export type PlanMode = 'start' | 'resume' | 'update';

const CLOSED = new Set(['done', 'abandoned']);

export function planMode(board: SprintBoard): PlanMode {
  if (board.interrupted !== null) return 'resume';
  return board.active === null ? 'start' : 'update';
}

/** The sprint the plan writes to: the one to start or finish starting, or the active one. */
export function plannedSprint(board: SprintBoard): SprintBoard['next'] {
  return board.interrupted ?? board.active ?? board.next;
}

/** Every task of the board: the active sprint's first, then the candidates, each in backlog order. */
export function boardRows(board: SprintBoard): SprintRow[] {
  return [...board.members, ...board.candidates];
}

/**
 * Why the task cannot join the sprint: a start takes only Ready tasks, as KanbAI's backlog does,
 * while a task added to an active sprint only has to be outside another team's sprint.
 */
export function blockersOf(row: SprintRow, mode: PlanMode): string[] {
  if (row.planned !== null) return [];
  if (mode !== 'update') return selectionBlockers(row);
  return row.otherSprint === null ? [] : [otherSprintBlocker(row.otherSprint)];
}

/** A closed task stays in the sprint it was closed in: its report counts it. */
export function isLocked(row: SprintRow): boolean {
  return row.planned !== null && CLOSED.has(row.status);
}

/**
 * The tasks the plan starts with: the active sprint's, the ones of the interrupted start, or for
 * a start the tasks queued for the next sprint that can join it, as KanbAI's sprint planning
 * preselects them.
 */
export function initialPlan(board: SprintBoard): Set<string> {
  const mode = planMode(board);
  if (mode === 'update') return new Set(board.members.map((row) => row.ref));
  if (board.interrupted !== null) {
    const interrupted = new Set(board.interrupted.tasks.map((task) => task.ref));
    return new Set(boardRows(board).flatMap((row) => (interrupted.has(row.ref) ? [row.ref] : [])));
  }
  return new Set(
    board.candidates
      .filter((row) => row.nextSprint && blockersOf(row, mode).length === 0)
      .map((row) => row.ref),
  );
}

export function planChanges(
  board: SprintBoard,
  inSprint: ReadonlySet<string>,
): { add: SprintRow[]; remove: SprintRow[] } {
  return {
    add: board.candidates.filter((row) => inSprint.has(row.ref)),
    remove: board.members.filter((row) => !inSprint.has(row.ref)),
  };
}
