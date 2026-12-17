import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import {
  FORGE_KINDS,
  NATIVE_STATUS_CATEGORIES,
  type ForgeKind,
  type ForgeUser,
  type NativeStatusCategory,
} from '../domain/types.js';
import type { ForgeLabelEvent, ForgeStateEvent } from './forge-client.js';

/**
 * Initial content of a fake forge, JSON-serializable so that `KANBAI_FORGE=fake` can read it from
 * a file. Timestamps are ISO 8601 with an offset (`2026-11-02T09:00:00Z`), milestone dates
 * `YYYY-MM-DD`. A timestamp left out takes the fake clock's current time.
 */
export interface FakeForgeSeed {
  /** Forge the fake mimics: URLs, error context, milestone start dates. Default `github`. */
  readonly forge?: ForgeKind;
  /** Host the fake serves. Default `github.com`. */
  readonly host?: string;
  /** The user the token belongs to. Default login `me`. */
  readonly currentUser?: ForgeUser;
  /**
   * Known users, for names and avatars. A login used elsewhere in the seed but listed nowhere
   * gets a user without name and a generated avatar URL.
   */
  readonly users?: readonly ForgeUser[];
  readonly repos?: readonly FakeRepoSeed[];
}

export interface FakeRepoSeed {
  /** Repository path (`acme/api`, `group/sub/web`), unique in the seed. */
  readonly path: string;
  /** Default `main`. */
  readonly defaultBranch?: string;
  /** Files of the default branch, by path relative to the root (`.kanbai.yaml`). */
  readonly files?: Readonly<Record<string, string>>;
  /** Labels of the repository. Labels used by issues are added when missing, color `#ededed`. */
  readonly labels?: readonly FakeLabelSeed[];
  readonly milestones?: readonly FakeMilestoneSeed[];
  readonly issues?: readonly FakeIssueSeed[];
  /**
   * Pull/merge requests, never returned as issues. They share the issue numbering on GitHub
   * only.
   */
  readonly pullRequests?: readonly FakePullRequestSeed[];
  /**
   * Native statuses of the repository, in display order (GitLab work item statuses, Premium and
   * Ultimate): with them, issues have a native status and the fake mimics GitLab's (setting a Done
   * or Canceled status closes the issue, closing sets the default closed status...). An empty list
   * is a GitLab Free project: issues have no status. Left out, the fake reads no native status at
   * all, as on GitHub. Only when the fake mimics GitLab. `FAKE_GITLAB_DEFAULT_STATUSES` are
   * GitLab's default statuses.
   */
  readonly statuses?: readonly FakeStatusSeed[];
}

export interface FakeStatusSeed {
  /** Unique in the repository. Default: generated from the position. */
  readonly id?: string;
  /** Unique in the repository, case ignored. */
  readonly name: string;
  readonly category: NativeStatusCategory;
}

/** The statuses of a GitLab group that defines none of its own. */
export const FAKE_GITLAB_DEFAULT_STATUSES: readonly FakeStatusSeed[] = [
  { name: 'To do', category: 'to-do' },
  { name: 'In progress', category: 'in-progress' },
  { name: 'Done', category: 'done' },
  { name: "Won't do", category: 'canceled' },
  { name: 'Duplicate', category: 'canceled' },
];

export interface FakeLabelSeed {
  readonly name: string;
  /** `#rrggbb`. Default `#ededed`. */
  readonly color?: string;
  /** Default empty. */
  readonly description?: string;
}

export interface FakeMilestoneSeed {
  readonly title: string;
  /** Default `open`. */
  readonly state?: 'open' | 'closed';
  /** Default empty. */
  readonly description?: string;
  /** `YYYY-MM-DD`. Dropped when the fake mimics GitHub, which has no milestone start date. */
  readonly startDate?: string;
  /** `YYYY-MM-DD`. */
  readonly dueDate?: string;
}

export interface FakeIssueSeed {
  /** Default: the next free number of the repository, in seed order. */
  readonly number?: number;
  readonly title: string;
  /** Default empty. */
  readonly body?: string;
  /** Default `open`. */
  readonly state?: 'open' | 'closed';
  readonly labels?: readonly string[];
  /** Logins. KanbAI expects at most one; several are allowed to seed the anomaly. */
  readonly assignees?: readonly string[];
  /** Login of the author. Default: the current user. */
  readonly author?: string;
  /** Title of a milestone of `milestones`. */
  readonly milestone?: string;
  readonly createdAt?: string;
  /** Default: the latest timestamp of the issue. */
  readonly updatedAt?: string;
  /** Oldest first. */
  readonly comments?: readonly FakeCommentSeed[];
  /** Default: one `added` event per label, by the author, at `createdAt`. */
  readonly labelEvents?: readonly ForgeLabelEvent[];
  /**
   * Default: none for an open issue; for a closed one, one `closed` event by the author at
   * `updatedAt` (else `createdAt`).
   */
  readonly stateEvents?: readonly ForgeStateEvent[];
  /**
   * Name of its native status, in a repository with `statuses`. Default: the default open
   * status (To do, else Triage) for an open issue, the default closed one (Done) for a closed one.
   */
  readonly status?: string;
  /** Native statuses set on it, oldest first. Default: none. */
  readonly statusEvents?: readonly FakeStatusEventSeed[];
}

export interface FakeStatusEventSeed {
  /** Name of the status set, which the repository's statuses may no longer have. */
  readonly status: string;
  readonly actor: string;
  readonly createdAt: string;
}

export interface FakeCommentSeed {
  /** Unique in the seed. Default: generated. */
  readonly id?: string;
  /** Login of the author. */
  readonly author: string;
  readonly body: string;
  readonly createdAt?: string;
  /** Default `createdAt`. */
  readonly updatedAt?: string;
}

export interface FakePullRequestSeed {
  /**
   * Default: the next free number. On GitHub, issues and pull requests share one sequence and
   * pull requests come after the issues; GitLab numbers merge requests apart, from 1.
   */
  readonly number?: number;
  /** Default `open`. */
  readonly state?: 'open' | 'closed' | 'merged';
  readonly milestone?: string;
  /** Numbers of the issues it closes (`Closes #n`). */
  readonly closes?: readonly number[];
  /** Numbers of the issues it mentions without closing them (`Refs #n`). */
  readonly mentions?: readonly number[];
  /** Default `Pull request <number>`. */
  readonly title?: string;
  /** Login of the author. Default: the current user. */
  readonly author?: string;
  /** Default false. */
  readonly draft?: boolean;
  /** Default: the time the fake forge was created. */
  readonly createdAt?: string;
  /** Default `createdAt`. */
  readonly updatedAt?: string;
  /** Logins of the users whose approval counts. Default none. */
  readonly approvedBy?: readonly string[];
  /**
   * Whether the forge says it has the approvals it needs to be merged
   * (`ForgeOpenChangeRequest.approved`). Default false.
   */
  readonly approved?: boolean;
}

const timestamp = z.iso.datetime({ offset: true });
const date = z.iso.date();
const login = z.string().min(1);

const userSchema = z.strictObject({
  login,
  name: z.string().nullable(),
  avatarUrl: z.string(),
});

const labelEventSchema = z.strictObject({
  label: z.string().min(1),
  action: z.enum(['added', 'removed']),
  actor: login,
  createdAt: timestamp,
});

const stateEventSchema = z.strictObject({
  action: z.enum(['closed', 'reopened']),
  actor: login,
  createdAt: timestamp,
});

const statusEventSchema = z.strictObject({
  status: z.string().min(1),
  actor: login,
  createdAt: timestamp,
});

const issueSchema = z.strictObject({
  number: z.int().positive().exactOptional(),
  title: z.string(),
  body: z.string().exactOptional(),
  state: z.enum(['open', 'closed']).exactOptional(),
  labels: z.array(z.string().min(1)).exactOptional(),
  assignees: z.array(login).exactOptional(),
  author: login.exactOptional(),
  milestone: z.string().min(1).exactOptional(),
  createdAt: timestamp.exactOptional(),
  updatedAt: timestamp.exactOptional(),
  comments: z
    .array(
      z.strictObject({
        id: z.string().min(1).exactOptional(),
        author: login,
        body: z.string(),
        createdAt: timestamp.exactOptional(),
        updatedAt: timestamp.exactOptional(),
      }),
    )
    .exactOptional(),
  labelEvents: z.array(labelEventSchema).exactOptional(),
  stateEvents: z.array(stateEventSchema).exactOptional(),
  status: z.string().min(1).exactOptional(),
  statusEvents: z.array(statusEventSchema).exactOptional(),
});

const repoSchema = z.strictObject({
  path: z.string().min(1),
  defaultBranch: z.string().min(1).exactOptional(),
  files: z.record(z.string(), z.string()).exactOptional(),
  labels: z
    .array(
      z.strictObject({
        name: z.string().min(1),
        color: z
          .string()
          .regex(/^#[0-9a-fA-F]{6}$/, 'expected #rrggbb')
          .exactOptional(),
        description: z.string().exactOptional(),
      }),
    )
    .exactOptional(),
  milestones: z
    .array(
      z.strictObject({
        title: z.string().min(1),
        state: z.enum(['open', 'closed']).exactOptional(),
        description: z.string().exactOptional(),
        startDate: date.exactOptional(),
        dueDate: date.exactOptional(),
      }),
    )
    .exactOptional(),
  issues: z.array(issueSchema).exactOptional(),
  pullRequests: z
    .array(
      z.strictObject({
        number: z.int().positive().exactOptional(),
        state: z.enum(['open', 'closed', 'merged']).exactOptional(),
        milestone: z.string().min(1).exactOptional(),
        closes: z.array(z.int().positive()).exactOptional(),
        mentions: z.array(z.int().positive()).exactOptional(),
        title: z.string().exactOptional(),
        author: login.exactOptional(),
        draft: z.boolean().exactOptional(),
        createdAt: timestamp.exactOptional(),
        updatedAt: timestamp.exactOptional(),
        approvedBy: z.array(login).exactOptional(),
        approved: z.boolean().exactOptional(),
      }),
    )
    .exactOptional(),
  statuses: z
    .array(
      z.strictObject({
        id: z.string().min(1).exactOptional(),
        name: z.string().min(1),
        category: z.enum(NATIVE_STATUS_CATEGORIES),
      }),
    )
    .exactOptional(),
});

/** Schema of `FakeForgeSeed`. Strict: unknown keys are errors, so typos are caught. */
export const fakeForgeSeedSchema = z.strictObject({
  forge: z.enum(FORGE_KINDS).exactOptional(),
  host: z.string().min(1).exactOptional(),
  currentUser: userSchema.exactOptional(),
  users: z.array(userSchema).exactOptional(),
  repos: z.array(repoSchema).exactOptional(),
});

/** A seed checked by `fakeForgeSeedSchema`. */
export type ParsedFakeForgeSeed = z.output<typeof fakeForgeSeedSchema>;

/** Validates a seed. Throws an `Error` listing every problem; `source` names it in the message. */
export function parseFakeForgeSeed(value: unknown, source = 'seed'): ParsedFakeForgeSeed {
  const result = fakeForgeSeedSchema.safeParse(value);
  if (!result.success) {
    throw new Error(`Invalid fake forge ${source}:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}

/**
 * Reads and validates a fake forge seed from a JSON file (`KANBAI_FAKE_SEED`). Throws an `Error`
 * naming the file when it cannot be read, is not JSON, or is not a valid seed.
 */
export async function loadFakeForgeSeed(filePath: string): Promise<FakeForgeSeed> {
  let text: string;
  try {
    text = await readFile(filePath, 'utf8');
  } catch (error) {
    throw new Error(`Cannot read the fake forge seed ${filePath}.`, { cause: error });
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (error) {
    throw new Error(`The fake forge seed ${filePath} is not valid JSON.`, { cause: error });
  }
  return parseFakeForgeSeed(json, `seed ${filePath}`);
}
