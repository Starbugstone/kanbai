import type { UserConfigStore } from '../config/user-config.js';
import {
  createRepositoryService,
  type ForgeProvider,
  type RepositoryService,
} from './repositories.js';
import { createReviewService, type ReviewService } from './reviews.js';
import { createSprintService, type SprintService } from './sprints.js';
import { createTaskReadService, type TaskReadService } from './tasks-read.js';
import { createTaskWorkflowService, type TaskWorkflowService } from './tasks-workflow.js';
import { createTaskWriteService, type TaskWriteService } from './tasks-write.js';

/** Every service of KanbAI, on one configuration and one set of forge clients. */
export interface KanbaiServices {
  /** The followed repositories. */
  readonly config: UserConfigStore;
  /** The forge client of a host. */
  readonly forgeProvider: ForgeProvider;
  readonly repositories: RepositoryService;
  /** Backlog and task details, cached per repository. */
  readonly taskReads: TaskReadService;
  /** Task creation and content, type, priority and story points changes. */
  readonly taskWrites: TaskWriteService;
  /** Status, assignment, blocking, abandoning and comments. */
  readonly taskWorkflow: TaskWorkflowService;
  /** Sprint discovery, start, addition, closing, capacity and meeting report. */
  readonly sprints: SprintService;
  /** Pull/merge requests waiting for the user's approval. */
  readonly reviews: ReviewService;
}

export interface KanbaiServicesOptions {
  readonly config: UserConfigStore;
  readonly forgeProvider: ForgeProvider;
}

/**
 * Builds the services on a configuration and a forge provider. The server and the CLI both use
 * it: the CLI calls the services directly, the server exposes them as a JSON API.
 */
export function createKanbaiServices(options: KanbaiServicesOptions): KanbaiServices {
  const { config, forgeProvider } = options;
  const repositories = createRepositoryService({ config, forgeProvider });
  const taskReads = createTaskReadService({ config, forgeProvider, repositories });
  const access = { config, forgeProvider, repositories, taskReads };
  const taskWrites = createTaskWriteService(access);
  return {
    config,
    forgeProvider,
    repositories,
    taskReads,
    taskWrites,
    taskWorkflow: createTaskWorkflowService(access),
    sprints: createSprintService({ ...access, taskWrites }),
    reviews: createReviewService({ config, forgeProvider }),
  };
}
