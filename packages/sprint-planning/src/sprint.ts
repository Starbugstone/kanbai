/**
 * The sprint name, title of the milestones of sprint N: `Sprint <N>`, `Sprint <N> · <team>` for
 * the sprints of a team.
 */
export function sprintTitle(number: number, team: string | null = null): string {
  return team === null ? `Sprint ${String(number)}` : `Sprint ${String(number)} · ${team}`;
}

/** Mean of the planned Done SP of the capacity history, null without a closed sprint. */
export function averageCapacity(
  history: readonly { readonly plannedDoneSp: number }[],
): number | null {
  if (history.length === 0) return null;
  const sum = history.reduce((total, sprint) => total + sprint.plannedDoneSp, 0);
  return Math.round((sum / history.length) * 100) / 100;
}

export function otherSprintBlocker(otherSprint: string): string {
  return `The task is in ${otherSprint}, a sprint of another team that is still open.`;
}

/**
 * Why a backlog task cannot be selected for a sprint start, empty when it can, from what KanbAI
 * says of it: it must be Ready, have the estimate its type requires (`missingStoryPoints`), and
 * not be in the open sprint of another team. KanbAI checks it again on preview.
 */
export function selectionBlockers(item: {
  readonly ready: boolean;
  readonly readyReasons: readonly { readonly message: string }[];
  readonly missingStoryPoints: boolean;
  readonly otherSprint?: string | null;
}): string[] {
  const blockers: string[] = [];
  if (item.otherSprint != null) blockers.push(otherSprintBlocker(item.otherSprint));
  if (!item.ready) {
    if (item.readyReasons.length === 0) blockers.push('The task is not Ready for work.');
    blockers.push(...item.readyReasons.map((reason) => reason.message));
  }
  if (item.missingStoryPoints) {
    blockers.push('The task has no estimate, and its type requires story points.');
  }
  return blockers;
}
