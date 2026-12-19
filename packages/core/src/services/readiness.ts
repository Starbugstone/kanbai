import { rulesForType, rulesTeams, type RepoRules } from '../config/repo-rules.js';
import { READY_LABEL } from '../domain/labels.js';
import { deriveTask, type TaskFacts } from '../domain/task.js';
import type { IssueSnapshot } from '../domain/types.js';
import type { ForgeClient } from '../forge/forge-client.js';
import { sameLabelName } from './labels.js';

/** Why a task is not Ready for work. */
export type ReadyBlocker =
  | { readonly code: 'closed'; readonly message: string }
  | { readonly code: 'blocked'; readonly message: string }
  | { readonly code: 'missing-dod'; readonly message: string }
  | { readonly code: 'missing-type'; readonly message: string }
  | { readonly code: 'multiple-types'; readonly message: string }
  | { readonly code: 'unknown-type'; readonly type: string; readonly message: string }
  | { readonly code: 'missing-team'; readonly message: string }
  | { readonly code: 'multiple-teams'; readonly message: string }
  | { readonly code: 'unknown-team'; readonly team: string; readonly message: string };

export type ReadyBlockerCode = ReadyBlocker['code'];

export interface Readiness {
  readonly ready: boolean;
  /** Every reason the task is not Ready, empty when it is. */
  readonly reasons: readonly ReadyBlocker[];
}

/**
 * Ready for work = open, not blocked, a Definition of Done section, exactly one type label whose
 * type the rules define, and in a repository with teams exactly one team label whose team the
 * rules declare. Computed from the current rules every time, so a rule change takes effect on the
 * next computation.
 */
export function computeReady(input: {
  readonly facts: TaskFacts;
  readonly rules: RepoRules;
}): Readiness {
  const { facts, rules } = input;
  const reasons: ReadyBlocker[] = [];
  if (facts.status === 'done' || facts.status === 'abandoned') {
    reasons.push({ code: 'closed', message: 'The issue is closed.' });
  }
  if (facts.blocked) {
    reasons.push({ code: 'blocked', message: 'The task is blocked.' });
  }
  const codes = new Set(facts.anomalies.map((anomaly) => anomaly.code));
  if (codes.has('missing-dod')) {
    reasons.push({
      code: 'missing-dod',
      message: 'The issue has no Definition of Done section.',
    });
  }
  const teams = rulesTeams(rules);
  if (teams !== null) {
    if (facts.team === null) {
      reasons.push(
        codes.has('multiple-teams')
          ? { code: 'multiple-teams', message: 'The issue has several team labels.' }
          : { code: 'missing-team', message: 'The issue has no team:* label.' },
      );
    } else if (!teams.includes(facts.team)) {
      reasons.push({
        code: 'unknown-team',
        team: facts.team,
        message: `The team "${facts.team}" is not declared in .kanbai.yaml.`,
      });
    }
  }
  if (facts.type === null) {
    if (codes.has('multiple-types')) {
      reasons.push({ code: 'multiple-types', message: 'The issue has several type labels.' });
    } else {
      reasons.push({ code: 'missing-type', message: 'The issue has no type:* label.' });
    }
  } else if (rulesForType(rules, facts.type) === null) {
    reasons.push({
      code: 'unknown-type',
      type: facts.type,
      message: `The type "${facts.type}" is not defined in .kanbai.yaml.`,
    });
  }
  return { ready: reasons.length === 0, reasons };
}

/**
 * Ready for work for `issue`, without writing anything. Pass the result to `writeReadiness` to
 * bring the forge in line.
 */
export function readReadiness(issue: IssueSnapshot, rules: RepoRules): Readiness {
  const facts = deriveTask(issue, Object.keys(rules.types), rulesTeams(rules));
  return computeReady({ facts, rules });
}

/**
 * Brings the `ready` label of `issue` in line with what `readReadiness` computed for the same
 * snapshot: adds the label when the task is Ready and lacks it, removes it when the task is not
 * Ready and has it; leaves the labels alone otherwise. On GitHub, where label names ignore case, a
 * case variant (`Ready`) counts as the `ready` label. Nothing is written when the forge is already
 * in line.
 */
export async function writeReadiness(
  forge: ForgeClient,
  repoPath: string,
  issue: IssueSnapshot,
  readiness: Readiness,
): Promise<void> {
  // On GitHub, `Ready` is the `ready` label (a case conflict provisioning reports): adding `ready`
  // again would attach nothing and repeat on every read.
  const hasReadyLabel = issue.labels.some((label) => sameLabelName(forge, label, READY_LABEL));
  if (readiness.ready && !hasReadyLabel) {
    await forge.addLabels(repoPath, issue.number, [READY_LABEL]);
  } else if (!readiness.ready && hasReadyLabel) {
    await forge.removeLabels(repoPath, issue.number, [READY_LABEL]);
  }
}
