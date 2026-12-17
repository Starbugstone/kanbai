import { LineCounter, parseDocument, type YAMLError } from 'yaml';
import { z } from 'zod';
import { isPlainObject } from '../domain/plain-object.js';

/** Pattern of a task type key: lowercase kebab-case. */
export const TYPE_KEY_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** Pattern of a team key: lowercase kebab-case, like a type key. */
export const TEAM_KEY_PATTERN = TYPE_KEY_PATTERN;

/** Error message for a missing value, or `message` for a present but invalid one. */
function requiredOr(message: string) {
  return (issue: { input?: unknown }) => (issue.input === undefined ? 'is required' : message);
}

const TYPE_KEY_ERROR = 'expected a lowercase kebab-case type key (a-z, 0-9 and single hyphens)';
const TEAM_KEY_ERROR = 'expected a lowercase kebab-case team key (a-z, 0-9 and single hyphens)';

const typeRuleSchema = z
  .strictObject(
    {
      // Approvals are gone: the key of older files is accepted and ignored, so they stay valid.
      approvals: z.unknown().optional(),
      storyPoints: z.enum(['required', 'optional'], {
        error: requiredOr("expected 'required' or 'optional'"),
      }),
    },
    { error: 'expected a mapping with `storyPoints`' },
  )
  .transform(({ storyPoints }) => ({ storyPoints }));

const repoRulesSchema = z.strictObject(
  {
    version: z.literal(1, { error: requiredOr('expected 1') }),
    types: z
      .record(z.string(), typeRuleSchema, { error: requiredOr('expected a mapping of types') })
      .superRefine(
        (types, ctx) => {
          const keys = Object.keys(types);
          if (keys.length === 0) {
            ctx.addIssue({ code: 'custom', message: 'expected at least one type' });
          }
          for (const key of keys.filter((key) => !TYPE_KEY_PATTERN.test(key))) {
            ctx.addIssue({ code: 'custom', path: [key], message: TYPE_KEY_ERROR });
          }
        },
        // Check the keys even when some values are invalid, so that every error is reported at once.
        { when: (payload) => isPlainObject(payload.value) },
      ),
    teams: z
      .array(
        z.string({ error: TEAM_KEY_ERROR }).regex(TEAM_KEY_PATTERN, { error: TEAM_KEY_ERROR }),
        {
          error: 'expected a list of team keys',
        },
      )
      .min(1, { error: 'expected at least one team' })
      .superRefine((teams, ctx) => {
        teams.forEach((team, index) => {
          if (teams.indexOf(team) !== index) {
            ctx.addIssue({ code: 'custom', path: [index], message: `duplicate team "${team}"` });
          }
        });
      })
      .optional(),
  },
  { error: 'expected a mapping with `version` and `types`' },
);

/** Rules of one task type, from `.kanbai.yaml`. */
export type TypeRule = z.output<typeof typeRuleSchema>;

/** Whether a task type needs an estimate (`sp:*` label) to enter a sprint. */
export type StoryPointsPolicy = TypeRule['storyPoints'];

/** Validated content of a repository's `.kanbai.yaml`. */
export type RepoRules = z.infer<typeof repoRulesSchema>;

export type ParseRepoRulesResult = { ok: true; rules: RepoRules } | { ok: false; errors: string[] };

/**
 * Parses and validates the text of a `.kanbai.yaml` file. Never throws: invalid YAML and schema
 * violations are returned as human-readable errors prefixed with the YAML path of the faulty value.
 */
export function parseRepoRules(yamlText: string): ParseRepoRulesResult {
  const lineCounter = new LineCounter();
  const document = parseDocument(yamlText, { lineCounter, prettyErrors: false });
  if (document.errors.length > 0) {
    return {
      ok: false,
      errors: document.errors.map((error) => formatYamlError(error, lineCounter)),
    };
  }

  let data: unknown;
  try {
    data = document.toJS();
  } catch (error) {
    // `toJS` throws on excessive alias expansion, for instance.
    return {
      ok: false,
      errors: [`invalid YAML: ${error instanceof Error ? error.message : String(error)}`],
    };
  }

  const result = repoRulesSchema.safeParse(data);
  if (result.success) {
    return { ok: true, rules: result.data };
  }
  return { ok: false, errors: result.error.issues.flatMap(formatIssue) };
}

/** Team keys of a repository shared by several teams, null when it declares no team. */
export function rulesTeams(rules: RepoRules): readonly string[] | null {
  return rules.teams ?? null;
}

/** Returns the rules of the type `typeKey`, or null when the repository does not define it. */
export function rulesForType(rules: RepoRules, typeKey: string): TypeRule | null {
  return Object.hasOwn(rules.types, typeKey) ? (rules.types[typeKey] ?? null) : null;
}

/**
 * Whether a task of type `type` needs story points to enter a sprint: unless its type makes them
 * optional. A task without type, or of a type the repository does not define, needs them.
 */
export function requiresStoryPoints(rules: RepoRules, type: string | null): boolean {
  if (type === null) return true;
  return rulesForType(rules, type)?.storyPoints !== 'optional';
}

function formatYamlError(error: YAMLError, lineCounter: LineCounter): string {
  const { line, col } = lineCounter.linePos(error.pos[0]);
  const where = line > 0 ? ` at line ${line}, column ${col}` : '';
  return `invalid YAML${where}: ${error.message}`;
}

function formatIssue(issue: z.core.$ZodIssue): string[] {
  const path = formatPath(issue.path);
  if (issue.code === 'unrecognized_keys') {
    return issue.keys.map((key) => `${formatPath([...issue.path, key])}: unknown key`);
  }
  return [`${path}: ${issue.message}`];
}

function formatPath(path: readonly PropertyKey[]): string {
  return path.length === 0 ? '(root)' : path.map(String).join('.');
}

/** Default `.kanbai.yaml`, printed when a repository has none or an invalid one. */
export const DEFAULT_REPO_RULES_YAML = `# KanbAI repository rules.
# Reference: https://github.com/Rezouce/kanbai/blob/main/docs/forge-conventions.md#repository-rules-kanbaiyaml
version: 1
types:
  feature: { storyPoints: required }
  bugfix: { storyPoints: optional }
  technical-debt: { storyPoints: required }
  test: { storyPoints: required }
  documentation: { storyPoints: required }
  migration: { storyPoints: required }
  deployment: { storyPoints: required }
`;
