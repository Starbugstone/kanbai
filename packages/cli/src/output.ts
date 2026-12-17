import type {
  BacklogItem,
  CapacityHistory,
  FollowedRepository,
  ForgeUpload,
  ForgeUser,
  MeetingReportRow,
  PendingReview,
  ProvisionLabelsResult,
  RepoRef,
  RepoRules,
  RepoWarning,
  ReportWarning,
  Sprint,
  SprintMismatch,
  SprintState,
  SprintTaskItem,
  SprintTotals,
  SprintWarning,
  TaskDetail,
  TimeReportResult,
} from '@kanbai/core';
import type {
  Card,
  Decision,
  Lobby,
  Phase,
  RoomSnapshot,
  TaskDetails,
  TaskSummary,
} from '@kanbai/poker-server/protocol';

/*
 * JSON documents the commands print on stdout with `--json`. They are a contract for agents:
 * fields are only ever added. Documented in docs/cli.md.
 */

/** Printed on stderr with `--json` when a command fails (exit code 1, 2 or 3). */
export interface CliErrorOutput {
  readonly error: {
    /** Stable, kebab-case. Business refusals keep the code of the service. */
    readonly code: string;
    /** English, actionable. Never contains a token. */
    readonly message: string;
    /** Depends on the code; null when there is nothing more to say. */
    readonly details: unknown;
  };
}

/** `kanbai repo add`. */
export interface RepoAddOutput {
  /** The repository as saved, with the path spelled the way the forge returns it. */
  readonly repo: RepoRef;
  readonly alreadyFollowed: boolean;
  readonly rules: RepoRules;
  /** Labels created by label provisioning, and the labels that exist under another case. */
  readonly labels: ProvisionLabelsResult;
}

/** `kanbai repo list`. */
export interface RepoListOutput {
  /** In configuration order, with their rules read again from the forge. */
  readonly repos: readonly FollowedRepository[];
}

/** `kanbai repo remove`. */
export interface RepoRemoveOutput {
  readonly repo: RepoRef;
}

/** `kanbai list`: the tasks an agent may take. */
export interface AvailableTasksOutput {
  /** The active sprint, null when there is none (then `items` is empty). */
  readonly sprint: number | null;
  /** Team of the sprint: the user's, null when they have none. */
  readonly team: string | null;
  /** To do, unassigned, not blocked tasks of the active sprint, in backlog order. */
  readonly items: readonly BacklogItem[];
  readonly warnings: readonly RepoWarning[];
  /** How to finish a task: with a pull/merge request. */
  readonly finish: string;
}

/** `kanbai backlog`. */
export interface BacklogOutput {
  /** Open tasks of every readable followed repository, filtered, in backlog order. */
  readonly items: readonly BacklogItem[];
  readonly warnings: readonly RepoWarning[];
}

/** `kanbai reviews`. */
export interface ReviewsOutput {
  /**
   * Open pull/merge requests of every readable followed repository, not drafts, not yours, not
   * approved by you, oldest first.
   */
  readonly items: readonly PendingReview[];
  readonly warnings: readonly RepoWarning[];
}

/** `kanbai team`: the team of the user, null when they have none. */
export interface TeamOutput {
  readonly team: string | null;
}

/** `kanbai repo rename`. */
export interface RepoRenameOutput {
  readonly repo: RepoRef;
  /** The display name, null when it was removed. */
  readonly name: string | null;
}

/** `kanbai repo users`: who a task of the repository can be assigned to. */
export interface RepoUsersOutput {
  readonly repo: RepoRef;
  readonly users: readonly ForgeUser[];
}

/**
 * `kanbai get`, `create`, `edit`, `comment`, `block`, `unblock`, `todo`, `done`, `reopen`,
 * `abandon`, `assign`: the task as the forge has it now.
 */
export interface TaskOutput {
  readonly task: TaskDetail;
  readonly warnings: readonly RepoWarning[];
}

/** `kanbai attach`: the task after the write, and the file as the forge stored it. */
export interface AttachOutput extends TaskOutput {
  readonly file: ForgeUpload;
}

/** `kanbai start`. */
export interface StartOutput extends TaskOutput {
  /** How to finish this task: with a pull/merge request. */
  readonly finish: string;
}

/** `kanbai sprint list`. */
export interface SprintListOutput {
  /** Highest number first. */
  readonly sprints: readonly Sprint[];
  readonly warnings: readonly SprintWarning[];
  /** Repositories whose milestones could not be read. Their sprints are missing. */
  readonly repoWarnings: readonly RepoWarning[];
}

/** `kanbai sprint show`: the tasks of a sprint, the Kanban board of the web UI. */
export interface SprintShowOutput {
  /** Null when no sprint is active and no number was given (then `tasks` is empty). */
  readonly sprint: Sprint | null;
  /** In backlog order. */
  readonly tasks: readonly SprintTaskItem[];
  readonly sprintWarnings: readonly SprintWarning[];
  readonly warnings: readonly RepoWarning[];
}

/** `kanbai sprint add`. */
export interface SprintAddOutput {
  readonly sprint: number;
  /** Team of the sprint: the user's, null when they have none. */
  readonly team: string | null;
  /** The `Sprint <N>` milestone did not exist in the task repository and was created. */
  readonly milestoneCreated: boolean;
  /**
   * The task had been taken out of the sprint: it is back with the state it had (Planned or Not
   * planned), without added comment.
   */
  readonly restored: boolean;
  readonly task: TaskDetail;
  readonly warnings: readonly RepoWarning[];
}

/** `kanbai sprint remove`: the task taken out of the active sprint. */
export interface SprintRemoveOutput {
  readonly sprint: number;
  /** Team of the sprint: the user's, null when they have none. */
  readonly team: string | null;
  readonly task: TaskDetail;
  readonly warnings: readonly RepoWarning[];
}

/** `kanbai sprint queue` / `unqueue`: the task queued for the next sprint, or taken out of it. */
export interface SprintQueueOutput {
  /** Team of the next sprint: the user's, null when they have none. */
  readonly team: string | null;
  /** The label written or removed: `next-sprint`, `next-sprint:<team>`. */
  readonly label: string;
  readonly task: TaskDetail;
  readonly warnings: readonly RepoWarning[];
}

/** `kanbai sprint report`: the meeting report of a sprint. */
export interface SprintReportOutput {
  readonly sprint: number;
  /** Team of the sprint: the user's, null when they have none. */
  readonly team: string | null;
  readonly state: SprintState;
  readonly startedOn: string | null;
  readonly closedOn: string | null;
  readonly rows: readonly MeetingReportRow[];
  /** Story points totals of `rows`: planned SP, Done SP (null while no row is closed), and the Done SP of Not planned tasks. */
  readonly totals: SprintTotals;
  readonly warnings: readonly ReportWarning[];
  readonly sprintWarnings: readonly SprintWarning[];
  readonly repoWarnings: readonly RepoWarning[];
}

/** `kanbai sprint capacity`: Done SP of the last closed sprints. */
export type SprintCapacityOutput = CapacityHistory;

/** `kanbai sprint time`: the working hours spent during a sprint, per user and per repository and type. */
export type SprintTimeOutput = Omit<Extract<TimeReportResult, { ok: true }>, 'ok'>;

/** `kanbai sprint check`: closing comments against milestone summaries. */
export interface SprintCheckOutput {
  readonly sprint: number;
  /** Team of the sprint: the user's, null when they have none. */
  readonly team: string | null;
  readonly mismatches: readonly SprintMismatch[];
  readonly repoWarnings: readonly RepoWarning[];
}

/** `kanbai serve`, once the server listens. It keeps running until the process stops. */
export interface ServeOutput {
  /** `http://127.0.0.1:<port>`. */
  readonly url: string;
  readonly port: number;
  /** `real`, or `fake` with `KANBAI_FORGE=fake`. */
  readonly forge: 'real' | 'fake';
  readonly warnings?: readonly string[];
}

/** `kanbai help [topic…]`: the help of a command, or the agent guide for `help agents`. */
export interface HelpOutput {
  /** `agents`, a command (`repo add`), or null for the program. */
  readonly topic: string | null;
  /** Markdown for `agents`, the `--help` text otherwise. */
  readonly text: string;
}

/** Your seat in a poker room, as `kanbai poker` commands report it. */
export interface PokerSeatView {
  readonly playerId: string;
  readonly name: string;
  /** Seated as an AI: each card needs `--reason`. */
  readonly ai: boolean;
  /** The room still knows the seat (false once the session was closed or you were removed). */
  readonly seated: boolean;
  readonly spectator: boolean;
  /** You played a card this round. The room hides every card, yours included, until the reveal. */
  readonly voted: boolean;
  /** When an AI seat's token stops working (ISO 8601): join again after it. Null for a human. */
  readonly expiresAt: string | null;
}

/** `kanbai poker state`. */
export interface PokerStateOutput {
  /** The room, as resolved from `--url` or `KANBAI_POKER_URL`. */
  readonly url: string;
  /** Cards and AI reasons stay null until the reveal. */
  readonly room: (RoomSnapshot & { readonly queue: readonly [] }) | Lobby;
  /** Null when you hold no seat in this room. */
  readonly you: PokerSeatView | null;
}

/** `kanbai poker task` and `kanbai poker wait`: what an estimate needs. */
export interface PokerTaskOutput {
  readonly url: string;
  readonly phase: Phase;
  /** Pass it to `kanbai poker vote --round`, so a late card is refused instead of landing on the next task. */
  readonly round: number;
  /** Null in a free round: nothing to estimate. */
  readonly task: TaskSummary | null;
  /** The issue: description, Definition of Done (Markdown), status, assignee. Null when it could not be read. */
  readonly details: TaskDetails | null;
  /** Why `details` is null although there is a task. */
  readonly detailsError: string | null;
  /** The cards you may play. `?` and `coffee` are not estimates. */
  readonly cards: readonly Card[];
  /** What an AI player's `--reason` must fit in. */
  readonly reasonRules: { readonly maxSentences: number; readonly maxLength: number };
  /** The estimates decided in this session, newest first: the team's scale. */
  readonly decisions: readonly Decision[];
  readonly you: PokerSeatView | null;
  /** What to do next, as a command line when it is your turn to vote. */
  readonly next: string;
}

/** `kanbai poker join`. */
export interface PokerJoinOutput {
  readonly url: string;
  readonly you: PokerSeatView;
  /** You already held a seat in this room: it was kept, nothing was joined. */
  readonly alreadySeated: boolean;
  /**
   * The seat. KanbAI does not store it: give it to the next `kanbai poker` commands with
   * `--token` or `KANBAI_POKER_TOKEN`. Anyone holding it plays from this seat.
   */
  readonly token: string;
  /** When an AI seat's token stops working (ISO 8601). Null for a human. */
  readonly expiresAt: string | null;
}

/** `kanbai poker vote`. */
export interface PokerVoteOutput {
  readonly url: string;
  readonly card: Card;
  /** As the room stores it, null for a human. */
  readonly reason: string | null;
  readonly round: number;
  /** The task the card was played on, null in a free round. */
  readonly task: TaskSummary | null;
}

/** `kanbai poker leave`. */
export interface PokerLeaveOutput {
  readonly url: string;
  /** False when you held no seat in this room. */
  readonly left: boolean;
}
