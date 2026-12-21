/** Name of the product, as shown in the UI and the CLI. */
export const PRODUCT_NAME = 'KanbAI';

export {
  DEFAULT_REPO_RULES_YAML,
  TEAM_KEY_PATTERN,
  TYPE_KEY_PATTERN,
  parseRepoRules,
  requiresStoryPoints,
  rulesForType,
  rulesTeams,
  type ParseRepoRulesResult,
  type RepoRules,
  type TypeRule,
} from './config/repo-rules.js';
export * from './domain/index.js';
export * from './forge/index.js';
export {
  UserConfigError,
  createFileUserConfigStore,
  emptyUserConfig,
  readUserConfig,
  repoName,
  repoNameKey,
  resolveUserConfigPath,
  userTeam,
  writeUserConfig,
  type UserConfig,
  type UserConfigPathContext,
  type UserConfigStore,
} from './config/user-config.js';
export * from './services/index.js';
