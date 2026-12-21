<script setup lang="ts">
import { ref } from 'vue';
import { useApi } from '../../composables/useApi.js';
import {
  dodForEdit,
  isChecklist,
  parseDod,
  sameCriteria,
  type DodCriterion,
} from '../../markdown/dod.js';
import DodEditor from '../markdown/DodEditor.vue';
import MarkdownEditor from '../markdown/MarkdownEditor.vue';
import MarkdownView from '../markdown/MarkdownView.vue';
import AppButton from '../ui/AppButton.vue';
import AppIcon from '../ui/AppIcon.vue';
import ErrorBanner from '../ui/ErrorBanner.vue';
import { taskEndpoint, taskParam, type TaskBody, type TaskDetail } from './task.js';

/**
 * Description and Definition of Done of a task, shown as the forge has them, and edited together.
 * Only the sections that changed are sent.
 */
const props = defineProps<{ task: TaskDetail }>();
const emit = defineEmits<{ updated: [body: TaskBody] }>();

const { send, loading, error } = useApi();
const editing = ref(false);
const description = ref('');
/** Files are being uploaded into the description: saving now would save their placeholders. */
const uploading = ref(false);
const criteria = ref<DodCriterion[]>([]);
/** The criteria as the editor opened, to tell whether the Definition of Done changed. */
let initialCriteria: DodCriterion[] = [];
/** The content as the editors opened: the server refuses a section changed on the forge since. */
let base: { description: string; definitionOfDone: string | null } = {
  description: '',
  definitionOfDone: null,
};
/** The section holds more than a checkbox list: saving it rewrites it as one. */
const rewritesDod = ref(false);

function edit(): void {
  description.value = props.task.description;
  base = {
    description: props.task.description,
    definitionOfDone: props.task.definitionOfDone.text,
  };
  uploading.value = false;
  // Every line of the section becomes a criterion, so that nothing written on the forge (a
  // line of prose, a nested list) is dropped without being seen.
  const text = props.task.definitionOfDone.text;
  initialCriteria = text === null ? [] : parseDod(text);
  criteria.value = initialCriteria.map((criterion) => ({ ...criterion }));
  rewritesDod.value = text !== null && !isChecklist(text);
  error.value = null;
  editing.value = true;
}

async function save(): Promise<void> {
  if (uploading.value) return;
  const json: {
    description?: string;
    definitionOfDone?: string[];
    base?: { description: string; definitionOfDone: string | null };
  } = {};
  if (description.value !== base.description) json.description = description.value;
  if (!sameCriteria(criteria.value, initialCriteria)) {
    json.definitionOfDone = dodForEdit(criteria.value);
  }
  if (Object.keys(json).length === 0) {
    editing.value = false;
    return;
  }
  json.base = base;
  try {
    const body = await send((api) =>
      taskEndpoint(api).$patch({ param: taskParam(props.task), json }),
    );
    editing.value = false;
    emit('updated', body);
  } catch {
    // Shown by the error banner; the editors keep what was typed.
  }
}
</script>

<template>
  <section
    class="flex flex-col gap-4 rounded-card border border-border bg-surface p-5"
    data-testid="task-content"
  >
    <template v-if="editing">
      <div class="flex flex-col gap-1.5">
        <h3 class="m-0 text-[13px] font-semibold text-text-secondary">Description</h3>
        <MarkdownEditor
          v-model="description"
          v-model:uploading="uploading"
          label="Description"
          :base-url="task.url"
          :uploads-url="task.uploadsUrl ?? undefined"
          :repo="task.repo"
          :disabled="loading"
        />
      </div>
      <div class="flex flex-col gap-1.5">
        <h3 class="m-0 text-[13px] font-semibold text-text-secondary">Definition of Done</h3>
        <p
          v-if="rewritesDod"
          class="m-0 rounded-control border border-border bg-warning-soft px-3 py-2 text-[13px] text-warning-text"
          data-testid="dod-rewrite-warning"
        >
          This Definition of Done is not only a checkbox list. Each of its lines is a criterion
          below; changing them saves the section as a checkbox list.
        </p>
        <DodEditor v-model="criteria" checkable />
      </div>
      <ErrorBanner v-if="error" :error="error" title="Not saved." />
      <div class="flex justify-end gap-2">
        <AppButton :disabled="loading" data-testid="content-cancel" @click="editing = false">
          Cancel
        </AppButton>
        <AppButton
          variant="primary"
          :disabled="loading || uploading"
          data-testid="content-save"
          @click="save"
        >
          Save
        </AppButton>
      </div>
    </template>

    <template v-else>
      <div class="flex items-start gap-2">
        <h3 class="m-0 flex-1 text-[13px] font-semibold text-text-secondary">Description</h3>
        <AppButton size="sm" variant="ghost" icon="edit" data-testid="content-edit" @click="edit">
          Edit
        </AppButton>
      </div>
      <div data-testid="task-description">
        <MarkdownView
          :source="task.description"
          :base-url="task.url"
          :uploads-url="task.uploadsUrl ?? undefined"
          empty-text="No description."
        />
      </div>
      <h3 class="m-0 text-[13px] font-semibold text-text-secondary">Definition of Done</h3>
      <ul
        v-if="
          task.definitionOfDone.criteria.length > 0 && isChecklist(task.definitionOfDone.text ?? '')
        "
        class="m-0 flex list-none flex-col gap-1 p-0"
        data-testid="task-dod"
      >
        <li
          v-for="(criterion, index) in task.definitionOfDone.criteria"
          :key="index"
          class="flex items-start gap-2 text-[13px]"
          data-testid="dod-criterion"
          :data-checked="criterion.checked"
        >
          <input
            type="checkbox"
            :checked="criterion.checked"
            disabled
            class="mt-0.5 size-4 flex-none accent-accent"
            :aria-label="`${criterion.text}: ${criterion.checked ? 'done' : 'not done'}`"
          />
          <span :class="criterion.checked ? 'text-text-secondary line-through' : ''">
            {{ criterion.text }}
          </span>
        </li>
      </ul>
      <div v-else-if="task.definitionOfDone.text !== null" data-testid="task-dod">
        <MarkdownView
          :source="task.definitionOfDone.text"
          :base-url="task.url"
          :uploads-url="task.uploadsUrl ?? undefined"
          empty-text="No criteria."
        />
      </div>
      <p v-else class="m-0 text-[13px] text-warning-text" data-testid="task-dod-missing">
        <AppIcon name="alert" class="inline align-[-3px]" /> This issue has no Definition of Done
        section. Edit to add one.
      </p>
    </template>
  </section>
</template>
