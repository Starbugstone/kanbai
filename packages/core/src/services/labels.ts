import type { RepoRules } from '../config/repo-rules.js';
import {
  ABANDONED_LABEL,
  BLOCKED_LABEL,
  IN_PROGRESS_LABEL,
  LABEL_COLORS,
  nextSprintLabel,
  PAUSED_LABEL,
  PRIORITY_LABELS,
  READY_LABEL,
  storyPointsLabel,
  teamLabel,
  typeLabel,
} from '../domain/labels.js';
import { PRIORITIES, type StoryPoints } from '../domain/types.js';
import type { ForgeClient, ForgeLabel } from '../forge/forge-client.js';
import { createLimiter, DEFAULT_READ_CONCURRENCY, type Limiter } from './common.js';

/**
 * One limit of label creations per forge client, so per host: many repositories provisioned at
 * once do not multiply the writes running on the same forge.
 */
const creationLimits = new WeakMap<ForgeClient, Limiter>();
const creationLimitOf = (forge: ForgeClient): Limiter => {
  let limit = creationLimits.get(forge);
  if (limit === undefined) {
    limit = createLimiter(DEFAULT_READ_CONCURRENCY);
    creationLimits.set(forge, limit);
  }
  return limit;
};

/** Description of every label KanbAI creates. */
export const MANAGED_LABEL_DESCRIPTION = 'Managed by KanbAI';

/**
 * Description of `paused`, the one label people set by hand on the forge: it says what it does,
 * for those who never open KanbAI.
 */
export const PAUSED_LABEL_DESCRIPTION =
  'Managed by KanbAI. Add it to pause the time tracking of a task In progress, remove it to resume.';

/** Description of the next sprint labels: the sprint start preselects their tasks. */
export const NEXT_SPRINT_LABEL_DESCRIPTION =
  'Managed by KanbAI. Queued for the next sprint: the sprint start preselects the task.';

/**
 * Labels KanbAI needs in a repository with these rules: one `type:<key>` per type, one
 * `team:<key>` per team, the four
 * `priority:*`, `status:in-progress`, `ready`, `blocked`, `abandoned` and `paused`, with their
 * reference colors. `sp:*` and `next-sprint` labels are not included: they are created on demand.
 */
export function requiredLabels(rules: RepoRules): ForgeLabel[] {
  const managed = (
    name: string,
    color: string,
    description = MANAGED_LABEL_DESCRIPTION,
  ): ForgeLabel => ({ name, color, description });
  return [
    ...Object.keys(rules.types).map((key) => managed(typeLabel(key), LABEL_COLORS.type)),
    ...(rules.teams ?? []).map((key) => managed(teamLabel(key), LABEL_COLORS.team)),
    ...PRIORITIES.map((priority) =>
      managed(PRIORITY_LABELS[priority], LABEL_COLORS.priority[priority]),
    ),
    managed(IN_PROGRESS_LABEL, LABEL_COLORS.inProgress),
    managed(READY_LABEL, LABEL_COLORS.ready),
    managed(BLOCKED_LABEL, LABEL_COLORS.blocked),
    managed(ABANDONED_LABEL, LABEL_COLORS.abandoned),
    managed(PAUSED_LABEL, LABEL_COLORS.paused, PAUSED_LABEL_DESCRIPTION),
  ];
}

// GitHub label names are case-insensitive (`Blocked` is `blocked`); GitLab's are not.
const labelKey = (forge: ForgeClient, name: string): string =>
  forge.forge === 'github' ? name.toLowerCase() : name;

/** Whether `a` and `b` name the same label on `forge`: ignoring case on GitHub, exactly on GitLab. */
export function sameLabelName(forge: ForgeClient, a: string, b: string): boolean {
  return labelKey(forge, a) === labelKey(forge, b);
}

/**
 * A label KanbAI needs exists on GitHub under another case (`Blocked` for `blocked`). GitHub
 * refuses to create the exact name and attaches the existing label instead, which KanbAI does not
 * recognize, since it matches label names exactly. The user has to rename the label on the forge.
 */
export interface LabelCaseConflict {
  /** Name KanbAI needs (`blocked`). */
  readonly expected: string;
  /** Name the repository has (`Blocked`). */
  readonly existing: string;
}

/** Thrown when a label KanbAI must put on an issue exists only under another case. */
export class LabelCaseConflictError extends Error {
  readonly expected: string;
  readonly existing: string;

  constructor(repoPath: string, conflict: LabelCaseConflict) {
    super(
      `The label "${conflict.existing}" of ${repoPath} must be renamed "${conflict.expected}": ` +
        'KanbAI matches label names exactly.',
    );
    this.name = 'LabelCaseConflictError';
    this.expected = conflict.expected;
    this.existing = conflict.existing;
  }
}

/** Result of `provisionLabels`. */
export interface ProvisionLabelsResult {
  /** Labels created, in the order of `requiredLabels`. */
  readonly created: ForgeLabel[];
  /**
   * Required labels that exist only under another case (GitHub only), in the order of
   * `requiredLabels`. They were not created; the caller should warn.
   */
  readonly caseConflicts: LabelCaseConflict[];
}

/**
 * Creates in the repository the labels `requiredLabels(rules)` lists and the repository lacks.
 * Existing labels are never deleted, recolored or described again, even with another color.
 * Run it when following a repository and again when its rules change, so that a type or team added
 * to `.kanbai.yaml` gets its label. On GitHub, a required label that exists under another case is
 * not created (GitHub would refuse it) and is reported in `caseConflicts`.
 */
export async function provisionLabels(
  forge: ForgeClient,
  repoPath: string,
  rules: RepoRules,
  /** The labels of the repository, when the caller already reads them. */
  labels: Promise<readonly ForgeLabel[]> = forge.listLabels(repoPath),
): Promise<ProvisionLabelsResult> {
  const existing = new Map(
    (await labels).map((label) => [labelKey(forge, label.name), label.name]),
  );
  const toCreate: ForgeLabel[] = [];
  const caseConflicts: LabelCaseConflict[] = [];
  for (const label of requiredLabels(rules)) {
    const key = labelKey(forge, label.name);
    const existingName = existing.get(key);
    if (existingName === undefined) {
      toCreate.push(label);
      existing.set(key, label.name);
    } else if (existingName !== label.name) {
      caseConflicts.push({ expected: label.name, existing: existingName });
    }
  }
  const limit = creationLimitOf(forge);
  // Every creation ends before a failure is thrown: a retry then reads the labels they made.
  const results = await Promise.allSettled(
    toCreate.map((label) => limit(() => forge.createLabel(repoPath, label))),
  );
  const created: ForgeLabel[] = [];
  for (const result of results) {
    if (result.status === 'rejected') throw result.reason;
    created.push(result.value);
  }
  return { created, caseConflicts };
}

/**
 * The name under which the repository has the label `name`: `name` itself, another case of it on
 * GitHub (`Next-Sprint` for `next-sprint`, a case conflict), or null when it lacks the label.
 */
export async function existingLabelName(
  forge: ForgeClient,
  repoPath: string,
  name: string,
): Promise<string | null> {
  const existing = (await forge.listLabels(repoPath)).find((candidate) =>
    sameLabelName(forge, candidate.name, name),
  );
  return existing?.name ?? null;
}

/**
 * Creates `label` when the repository lacks it, and returns its name. Throws a
 * `LabelCaseConflictError` when GitHub has the label under another case: GitHub would attach
 * that label, which KanbAI does not recognize. When the creation fails because another write
 * created the label in the meantime, the label is read again.
 */
async function ensureLabel(
  forge: ForgeClient,
  repoPath: string,
  label: ForgeLabel,
): Promise<string> {
  const { name } = label;
  // The exact name, `null` when the repository lacks the label; throws on a case conflict.
  const lookup = async (): Promise<string | null> => {
    const existing = await existingLabelName(forge, repoPath, name);
    if (existing !== null && existing !== name) {
      throw new LabelCaseConflictError(repoPath, { expected: name, existing });
    }
    return existing;
  };
  if ((await lookup()) !== null) return name;
  try {
    await forge.createLabel(repoPath, label);
  } catch (error) {
    // Two writes race: the forge refuses the second creation.
    if ((await lookup()) !== null) return name;
    throw error;
  }
  return name;
}

/**
 * Creates the `sp:<value>` label, in the canonical format (`2.50` gives `sp:2.5`), when the
 * repository lacks it, and returns its name. Throws like `formatStoryPoints` for an invalid
 * value, and a `LabelCaseConflictError` when GitHub has the label under another case (`SP:3`).
 */
export async function ensureStoryPointsLabel(
  forge: ForgeClient,
  repoPath: string,
  value: StoryPoints,
): Promise<string> {
  return ensureLabel(forge, repoPath, {
    name: storyPointsLabel(value),
    color: LABEL_COLORS.storyPoints,
    description: MANAGED_LABEL_DESCRIPTION,
  });
}

/**
 * Creates the next sprint label of `team` (`nextSprintLabel`) when the repository lacks it, and
 * returns its name. Throws a `LabelCaseConflictError` like `ensureStoryPointsLabel`.
 */
export async function ensureNextSprintLabel(
  forge: ForgeClient,
  repoPath: string,
  team: string | null,
): Promise<string> {
  return ensureLabel(forge, repoPath, {
    name: nextSprintLabel(team),
    color: LABEL_COLORS.nextSprint,
    description: NEXT_SPRINT_LABEL_DESCRIPTION,
  });
}
