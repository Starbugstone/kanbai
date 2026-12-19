import { describe, expect, it } from 'vitest';
import * as core from './index.js';

describe('@kanbai/core', () => {
  it('exposes the product name', () => {
    expect(core.PRODUCT_NAME).toBe('KanbAI');
  });

  it('exports the domain model', () => {
    for (const name of [
      'deriveTask',
      'formatIssueBody',
      'parseIssueBody',
      'isBlank',
      'validateNewTaskBody',
      'ISSUE_BODY_MARKER',
      'deriveStatus',
      'compareBacklog',
      'backlogComparator',
      'BACKLOG_SORTS',
      'formatStoryPoints',
      'parseStoryPointsLabel',
      'storyPointsLabel',
      'typeLabel',
      'parseTypeLabel',
      'priorityLabel',
      'parsePriorityLabel',
      'statusDisplayName',
      'LABEL_COLORS',
      'IN_PROGRESS_LABEL',
      'READY_LABEL',
      'BLOCKED_LABEL',
      'ABANDONED_LABEL',
      'formatStartComment',
      'parseSprintComment',
      'formatMilestoneDescription',
      'parseMilestoneDescription',
      'parseTaskEventComment',
    ]) {
      expect(core, name).toHaveProperty(name);
    }
  });

  it('exports the forge client errors and the fake forge', () => {
    for (const name of [
      'ForgeError',
      'ForgeAuthError',
      'ForgeNotFoundError',
      'ForgePermissionError',
      'ForgeRateLimitError',
      'createFakeForge',
      'loadFakeForgeSeed',
      'parseFakeForgeSeed',
    ]) {
      expect(core, name).toHaveProperty(name);
    }
  });

  it('exports the label services', () => {
    for (const name of [
      'provisionLabels',
      'ensureStoryPointsLabel',
      'requiredLabels',
      'LabelCaseConflictError',
    ]) {
      expect(core, name).toHaveProperty(name);
    }
  });

  it('exports the user configuration and the repository service', () => {
    for (const name of [
      'resolveUserConfigPath',
      'readUserConfig',
      'writeUserConfig',
      'createFileUserConfigStore',
      'UserConfigError',
      'createRepositoryService',
      'DEFAULT_REPO_RULES_YAML',
    ]) {
      expect(core, name).toHaveProperty(name);
    }
  });

  it('exports the shared service helpers and the sprint model', () => {
    for (const name of [
      'createLimiter',
      'DEFAULT_READ_CONCURRENCY',
      'repoKey',
      'sameRepo',
      'uniqueRepoWarnings',
      'sprintMilestoneTitle',
      'parseSprintMilestoneTitle',
      'otherOpenSprint',
      'activeSprintOf',
      'activeSprintNumber',
    ]) {
      expect(core, name).toHaveProperty(name);
    }
  });

  it('exports the readiness service', () => {
    for (const name of ['computeReady', 'readReadiness', 'writeReadiness', 'localDate']) {
      expect(core, name).toHaveProperty(name);
    }
  });
});
