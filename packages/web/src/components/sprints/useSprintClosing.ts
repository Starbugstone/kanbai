import { computed, onMounted, reactive, ref, shallowReadonly, shallowRef, watch } from 'vue';
import { useRouter } from 'vue-router';
import { ApiError } from '../../api.js';
import { parseStoryPoints, sprintTitle } from '@kanbai/sprint-planning';
import { useApi } from '../../composables/useApi.js';
import { useLatestRequest } from '../../composables/useLatestRequest.js';
import { useUnsavedChanges } from '../../composables/useUnsavedChanges.js';
import { repoKey } from '../repositories/repositories.js';
import type { TaskStatus } from '../task/task.js';
import { hoursText, parseHoursInput } from '../task/time.js';
import {
  VALIDATE_DELAY_MS,
  closeProgressOf,
  entrySp,
  fieldOf,
  fixedSp,
  initialDraft,
  invalidChecksOf,
  needsComment,
  taskKey,
  type CheckViolation,
  type CloseResult,
  type ClosingPreparation,
  type ClosingTask,
  type EntryDraft,
  type RepoCloseProgress,
  type TaskCheck,
  type ViolationField,
} from './closing.js';

/** A closing that stopped half way: the server's message and what each repository got. */
export interface IncompleteClosing {
  readonly message: string;
  readonly progress: RepoCloseProgress[] | null;
}

/** A message shown under a task of the form. */
export interface ClosingMessage {
  readonly code: string;
  readonly message: string;
}

/** Refusals that say the sprint read is no longer the active one: closed, or replaced. */
const SPRINT_GONE: ReadonlySet<string> = new Set(['no-active-sprint', 'sprint-mismatch']);

/**
 * The closing of the active sprint: reads it (`GET /api/sprints/active/closing`, and
 * `GET /api/sprints` for the repositories it closes), keeps what the user types for each task,
 * checks the entries on the server as the user types (`POST /api/sprints/active/closing/validate`,
 * debounced, the latest check wins), and closes it (`POST /api/sprints/active/close`), then opens
 * the backlog. Values typed and not written yet make leaving the screen ask first.
 * `onFirstRead` is called once the sprint is read for the first time, before its entries are
 * checked: the screen gives the focus to the first field. The state refs are read-only, except
 * `acceptCorrupted`, and the actions update them.
 */
export function useSprintClosing(onFirstRead: () => void) {
  const router = useRouter();
  const preparationApi = useApi();
  const sprintsApi = useApi();
  const validateApi = useApi();
  const closeApi = useApi();

  const preparation = shallowRef<ClosingPreparation | null>(null);
  /** Team of the sprint being closed, kept once it is closed; null without team. */
  const sprintTeam = shallowRef<string | null>(null);
  const loadError = shallowRef<ApiError | null>(null);
  const noActiveSprint = ref(false);
  /** Repositories whose `Sprint <N>` milestone the closing writes, from `GET /api/sprints`. */
  const sprintRepoCount = ref<number | null>(null);

  const drafts = reactive<Record<string, EntryDraft>>({});
  const acceptCorrupted = ref(false);
  /** Hours typed, by task key; prefilled with the hours tracked. */
  const hoursDrafts = reactive<Record<string, string>>({});

  /** Checks of the latest validation, by task key, and the entries they were made for. */
  const checks = shallowRef(new Map<string, TaskCheck>());
  const hoursChecks = shallowRef(new Map<string, TaskCheck>());
  const canClose = ref(false);
  const checkedEntries = ref<string | null>(null);
  const validateError = shallowRef<ApiError | null>(null);

  const closed = shallowRef<CloseResult | null>(null);
  const incomplete = shallowRef<IncompleteClosing | null>(null);

  const tasks = computed<readonly ClosingTask[]>(() => preparation.value?.tasks ?? []);

  /** Values typed and not written yet: leaving the screen or Refresh asks first. */
  useUnsavedChanges(
    () =>
      closed.value === null &&
      tasks.value.some((task) => {
        const key = taskKey(task.ref);
        const hours = hoursDrafts[key];
        if (hours !== undefined && task.closing?.trackedHours === undefined) {
          if (hours !== hoursText(trackedOf(task))) return true;
        }
        const draft = drafts[key];
        if (draft === undefined || task.closing !== null) return false;
        const initial = initialDraft(task);
        return (
          draft.done !== initial.done ||
          draft.remaining !== initial.remaining ||
          draft.comment.trim() !== ''
        );
      }),
  );
  /** Tasks that still need an entry: those without a closing comment posted already. */
  const openTasks = computed(() => tasks.value.filter((task) => task.closing === null));
  const corruptedTasks = computed(() => openTasks.value.filter((task) => task.corruptedRecords));

  const repoCount = computed(
    () => sprintRepoCount.value ?? new Set(tasks.value.map((task) => repoKey(task.ref.repo))).size,
  );

  function draftOf(task: ClosingTask): EntryDraft {
    return (drafts[taskKey(task.ref)] ??= initialDraft(task));
  }

  function checkOf(task: ClosingTask): TaskCheck | undefined {
    return checks.value.get(taskKey(task.ref));
  }

  function showsComment(task: ClosingTask): boolean {
    return needsComment(task, draftOf(task));
  }

  /** Working hours tracked on a task up to now, 0 when the server gave none. */
  function trackedOf(task: ClosingTask): number {
    const key = taskKey(task.ref);
    return (
      preparation.value?.time.tasks.find((item) => taskKey(item.ref) === key)?.trackedHours ?? 0
    );
  }

  function hoursDraftOf(task: ClosingTask): string {
    if (task.closing?.trackedHours !== undefined) return hoursText(task.closing.trackedHours);
    return hoursDrafts[taskKey(task.ref)] ?? hoursText(trackedOf(task));
  }

  function setHoursDraft(task: ClosingTask, text: string): void {
    hoursDrafts[taskKey(task.ref)] = text;
  }

  /** Hours that are empty or not a number: not sent, and the sprint cannot close. */
  function hoursNotANumber(task: ClosingTask): boolean {
    const hours = parseHoursInput(hoursDraftOf(task));
    return hours === null || Number.isNaN(hours);
  }

  function hoursMessagesOf(task: ClosingTask): ClosingMessage[] {
    if (hoursNotANumber(task)) {
      return [{ code: 'hours-not-a-number', message: 'Hours must be a number, 0 when none.' }];
    }
    return [...(hoursChecks.value.get(taskKey(task.ref))?.violations ?? [])];
  }

  const hoursTypingErrors = computed(() => tasks.value.some((task) => hoursNotANumber(task)));

  /** The hours sent to the server: every task, as typed. */
  const hours = computed(() =>
    tasks.value.flatMap((task) => {
      if (task.closing?.trackedHours !== undefined) return [];
      const value = parseHoursInput(hoursDraftOf(task));
      return value === null || Number.isNaN(value)
        ? []
        : [
            {
              repo: { host: task.ref.repo.host, path: task.ref.repo.path },
              number: task.ref.number,
              hours: value,
            },
          ];
    }),
  );

  /** The entries sent to the server: the comment only while its field is shown. */
  const entries = computed(() =>
    openTasks.value.map((task) => {
      const draft = draftOf(task);
      const comment = draft.comment.trim();
      return {
        repo: { host: task.ref.repo.host, path: task.ref.repo.path },
        number: task.ref.number,
        doneSp: entrySp(task, draft, 'done') ?? null,
        remainingSp: entrySp(task, draft, 'remaining') ?? null,
        ...(showsComment(task) && comment !== '' ? { comment } : {}),
      };
    }),
  );

  const request = computed(() => ({
    entries: entries.value,
    hours: hours.value,
    ...(preparation.value === null ? {} : { sprint: preparation.value.sprint }),
    ...(acceptCorrupted.value ? { acceptCorruptedRecords: true as const } : {}),
  }));
  const requestText = computed(() => JSON.stringify(request.value));

  /** The latest check wins; it waits for the user to stop typing. */
  const validation = useLatestRequest();
  /** A check is waiting or on its way. */
  const checking = computed(() => validation.scheduled.value || validateApi.loading.value);
  /** The checks shown belong to the entries shown, and no check is on its way. */
  const upToDate = computed(
    () => checkedEntries.value === requestText.value && !validateApi.loading.value,
  );
  /**
   * Keys of the tasks with a status or type write on its way to the forge: the closing waits for
   * them, since it writes the status and the type read from the forge.
   */
  const savingTasks = ref(new Set<string>());

  function onSaving(task: ClosingTask, saving: boolean): void {
    const next = new Set(savingTasks.value);
    if (saving) next.add(taskKey(task.ref));
    else next.delete(taskKey(task.ref));
    savingTasks.value = next;
  }

  /**
   * A status or a type of a task shown is being written. A task the sprint read again no longer
   * shows does not count: its select is gone and will not say when its write ends.
   */
  const writingField = computed(() =>
    tasks.value.some((task) => savingTasks.value.has(taskKey(task.ref))),
  );

  // A sprint closed or replaced since it was read cannot be closed from this form, nor while a
  // status or a type it would write is still on its way.
  const closable = computed(
    () =>
      upToDate.value &&
      canClose.value &&
      !hoursTypingErrors.value &&
      closed.value === null &&
      !sprintGone.value &&
      !writingField.value,
  );
  const violationCount = computed(
    () => [...checks.value.values()].filter((check) => check.violations.length > 0).length,
  );
  const hoursViolationCount = computed(
    () => tasks.value.filter((task) => hoursMessagesOf(task).length > 0).length,
  );

  /**
   * Refused checks that say the sprint changed on the forge since it was read: a task the table
   * does not show (added to the milestone), or a task no longer in it. Only a new read fixes them.
   */
  const strayChecks = computed(() => {
    const shown = new Set(tasks.value.map((task) => taskKey(task.ref)));
    return [...checks.value.entries()]
      .filter(
        ([key, check]) =>
          check.violations.length > 0 &&
          (!shown.has(key) || check.violations.some((v) => v.code === 'not-in-sprint')),
      )
      .map(([, check]) => check);
  });

  const sprintGone = computed(
    () => validateError.value !== null && SPRINT_GONE.has(validateError.value.code),
  );

  /** Violations of a check that are about one field, or about the task as a whole. */
  function violationsOf(task: ClosingTask, field: ViolationField): CheckViolation[] {
    return (checkOf(task)?.violations ?? []).filter((violation) => fieldOf(violation) === field);
  }

  function notANumber(text: string): boolean {
    return parseStoryPoints(text) === undefined;
  }

  /** What is typed in an editable story points field is not a number. */
  function spNotANumber(task: ClosingTask, field: 'done' | 'remaining'): boolean {
    return !fixedSp(task, field) && notANumber(draftOf(task)[field]);
  }

  function invalid(task: ClosingTask, field: 'done' | 'remaining' | 'comment'): boolean {
    if (field !== 'comment' && spNotANumber(task, field)) return true;
    return violationsOf(task, field).length > 0;
  }

  /** Messages shown under a task: the typing errors, then the server's violations. */
  function messagesOf(task: ClosingTask): ClosingMessage[] {
    // A task whose closing comment is posted only has its hours left to enter.
    if (task.closing !== null) return hoursMessagesOf(task);
    const local: ClosingMessage[] = [];
    if (spNotANumber(task, 'done')) {
      local.push({ code: 'done-not-a-number', message: 'Done story points must be a number.' });
    }
    if (spNotANumber(task, 'remaining')) {
      local.push({
        code: 'remaining-not-a-number',
        message: 'Remaining story points must be a number.',
      });
    }
    const server = (checkOf(task)?.violations ?? []).filter(
      // A field that is not a number is sent empty: its "required" violation would mislead.
      (violation) =>
        !(
          (violation.code === 'done-required' && spNotANumber(task, 'done')) ||
          (violation.code === 'remaining-required' && spNotANumber(task, 'remaining'))
        ),
    );
    return [...local, ...server, ...hoursMessagesOf(task)];
  }

  /**
   * A status changed from the form, already written on the forge: the row follows it, and the
   * entries are checked again, since the rules depend on whether the task is Done.
   */
  function onStatusChanged(
    task: ClosingTask,
    { status, assignee }: { status: TaskStatus; assignee: string | null },
  ): void {
    if (preparation.value === null) return;
    const draft = draftOf(task);
    const before = initialDraft(task);
    if (draft.done === before.done && draft.remaining === before.remaining) {
      // Values the form filled itself, never touched: they follow the new status.
      const after = initialDraft({ ...task, status });
      draft.done = after.done;
      draft.remaining = after.remaining;
    } else if (task.status === 'done' && status !== 'done' && draft.remaining.trim() === '0') {
      // The 0 of a Done task is not an estimate of what remains once it is open again.
      draft.remaining = '';
    }
    patchTask(task, { status, assignee });
    void validate();
  }

  /** The type read back after a write from the form. */
  function onTypeChanged(task: ClosingTask, type: string | null): void {
    patchTask(task, { type });
  }

  /** Replaces `task` in the preparation with the values read back from the forge. */
  function patchTask(
    task: ClosingTask,
    patch: Partial<Pick<ClosingTask, 'status' | 'assignee' | 'type'>>,
  ): void {
    const current = preparation.value;
    if (current === null) return;
    const key = taskKey(task.ref);
    preparation.value = {
      ...current,
      tasks: current.tasks.map((item) =>
        taskKey(item.ref) === key ? { ...item, ...patch } : item,
      ),
    };
  }

  /** The request of the check on its way, so that it is not sent twice. */
  let pendingText: string | null = null;

  async function validate(): Promise<void> {
    validation.cancel();
    if (preparation.value === null || closed.value !== null) return;
    const isLatest = validation.begin();
    const sent = requestText.value;
    const body = request.value;
    pendingText = sent;
    let answer;
    try {
      answer = await validateApi.send((api) =>
        api.api.sprints.active.closing.validate.$post({ json: body }),
      );
    } catch (failure) {
      if (isLatest()) {
        pendingText = null;
        validateError.value = ApiError.from(failure);
      }
      return;
    }
    // An answer for entries changed since is dropped: a newer check is on its way.
    if (!isLatest()) return;
    pendingText = null;
    validateError.value = null;
    applyChecks(answer.checks, answer.canClose, sent);
    hoursChecks.value = new Map(answer.hoursChecks.map((check) => [taskKey(check.ref), check]));
    // The entries went back to an earlier state while this check was on its way.
    if (requestText.value !== sent) scheduleValidation();
  }

  function applyChecks(list: readonly TaskCheck[], ok: boolean, sent: string): void {
    checks.value = new Map(list.map((check) => [taskKey(check.ref), check]));
    canClose.value = ok;
    checkedEntries.value = sent;
  }

  function scheduleValidation(): void {
    validation.schedule(() => void validate(), VALIDATE_DELAY_MS);
  }

  watch(requestText, (next) => {
    if (preparation.value === null || closed.value !== null) return;
    if (next === pendingText || (next === checkedEntries.value && validateError.value === null)) {
      // Back to the entries checked, or being checked: nothing new to ask.
      validation.cancel();
      return;
    }
    scheduleValidation();
  });

  /** Reads the sprint again, keeping what the user typed. */
  async function reloadSprint(): Promise<void> {
    await Promise.all([loadSprintRepos(), loadPreparation()]);
  }

  async function loadPreparation(): Promise<void> {
    let body;
    try {
      body = await preparationApi.send((api) => api.api.sprints.active.closing.$get());
    } catch (failure) {
      const error = ApiError.from(failure);
      if (error.code === 'no-active-sprint') {
        noActiveSprint.value = true;
        incomplete.value = null;
        preparation.value = null;
        loadError.value = null;
      } else {
        loadError.value = error;
      }
      return;
    }
    loadError.value = null;
    noActiveSprint.value = false;
    if (preparation.value !== null && preparation.value.sprint !== body.sprint) {
      // Another sprint: what was typed for the previous one does not apply, even to a task
      // carried over.
      for (const key of Object.keys(drafts)) Reflect.deleteProperty(drafts, key);
      for (const key of Object.keys(hoursDrafts)) Reflect.deleteProperty(hoursDrafts, key);
      checks.value = new Map();
      hoursChecks.value = new Map();
      checkedEntries.value = null;
      acceptCorrupted.value = false;
      // The partial closing it reports was for the previous sprint.
      incomplete.value = null;
    }
    const first = preparation.value === null;
    preparation.value = body;
    sprintTeam.value = body.team;
    for (const task of body.tasks) {
      draftOf(task);
      // The hours start as tracked when the screen reads the task, and keep what is typed after.
      if (task.closing?.trackedHours === undefined) {
        hoursDrafts[taskKey(task.ref)] ??= hoursText(trackedOf(task));
      }
    }
    if (first) onFirstRead();
    // The prefilled values are checked right away.
    await validate();
  }

  async function loadSprintRepos(): Promise<void> {
    const body = await sprintsApi.call((api) => api.api.sprints.$get({ query: {} }));
    const active = body?.sprints.find((sprint) => sprint.number === body.activeSprint);
    if (active !== undefined) {
      sprintRepoCount.value = active.repos.length;
    }
  }

  onMounted(() => {
    void loadSprintRepos();
    void loadPreparation();
  });

  /**
   * Closes the sprint with the entries shown, then opens the backlog with a notice of the closed
   * sprint. A closing that stops half way is reported, and the sprint read again; a refusal
   * shows the refused entries. Throws the error of a failed closing, for the confirmation.
   */
  async function closeSprint(): Promise<void> {
    const body = request.value;
    const sent = requestText.value;
    try {
      closed.value = await closeApi.send((api) =>
        api.api.sprints.active.close.$post({ json: body }),
      );
      incomplete.value = null;
      await router.push({
        path: '/backlog',
        state: {
          closedSprint: {
            title: sprintTitle(closed.value.sprint, sprintTeam.value),
            number: closed.value.sprint,
          },
        },
      });
    } catch (failure) {
      const error = ApiError.from(failure);
      if (error.code === 'sprint-close-incomplete') {
        incomplete.value = { message: error.message, progress: closeProgressOf(error.details) };
        // Tasks commented on now need no entry: read the sprint again.
        await loadPreparation();
        return;
      }
      if (SPRINT_GONE.has(error.code)) validateError.value = error;
      if (error.code === 'invalid-entries') {
        const refused = invalidChecksOf(error.details);
        if (refused !== null) applyChecks(refused, false, sent);
      }
      if (error.code === 'invalid-hours') {
        const refused = invalidChecksOf(error.details);
        if (refused !== null) {
          hoursChecks.value = new Map(refused.map((check) => [taskKey(check.ref), check]));
          canClose.value = false;
        }
      }
      throw error;
    }
  }

  return {
    preparation: shallowReadonly(preparation),
    sprintTeam: shallowReadonly(sprintTeam),
    loadError: shallowReadonly(loadError),
    noActiveSprint: shallowReadonly(noActiveSprint),
    validateError: shallowReadonly(validateError),
    closed: shallowReadonly(closed),
    incomplete: shallowReadonly(incomplete),
    acceptCorrupted,
    /** A read of the sprint is on its way. */
    reading: preparationApi.loading,
    /** The closing is on its way. */
    closing: closeApi.loading,
    tasks,
    openTasks,
    corruptedTasks,
    repoCount,
    checking,
    upToDate,
    closable,
    violationCount,
    hoursViolationCount,
    strayChecks,
    sprintGone,
    draftOf,
    showsComment,
    trackedOf,
    hoursDraftOf,
    setHoursDraft,
    hoursMessagesOf,
    invalid,
    messagesOf,
    onStatusChanged,
    onTypeChanged,
    onSaving,
    validate,
    reloadSprint,
    closeSprint,
  };
}
