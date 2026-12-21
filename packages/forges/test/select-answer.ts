import { Parser, type Directive, type Selection, type Variables } from '../src/graphql-cost.js';

/** Whether `@include` and `@skip` keep a selection, with `variables`. */
function included(directives: readonly Directive[], variables: Variables): boolean {
  return directives.every((directive) => {
    if (directive.name !== 'include' && directive.name !== 'skip') return true;
    const arg = directive.args.get('if');
    const value =
      arg?.kind === 'boolean'
        ? arg.value
        : arg?.kind === 'variable'
          ? variables[arg.name] === true
          : false;
    return directive.name === 'include' ? value : !value;
  });
}

/**
 * `data` cut down to what `query` selects with `variables`: at every depth, the keys it asks
 * (aliases included) and nothing else, without the fields `@include` or `@skip` leave out. Type
 * conditions are not checked: the fields of every fragment are kept. For the mock forges of the
 * tests, so that an answer holds only what the query asks, as the forges answer.
 */
export function selectAnswer(query: string, variables: Variables, data: unknown): unknown {
  const document = new Parser(query).document();
  const fieldsByKey = (
    selections: readonly Selection[],
    into: Map<string, Selection[]>,
    seen: ReadonlySet<string>,
  ): Map<string, Selection[]> => {
    for (const selection of selections) {
      if (!included(selection.directives, variables)) continue;
      if (selection.kind === 'field') {
        into.set(selection.key, [...(into.get(selection.key) ?? []), ...selection.selections]);
      } else if (selection.kind === 'inline') {
        fieldsByKey(selection.selections, into, seen);
      } else if (!seen.has(selection.name)) {
        const fragment = document.fragments.get(selection.name);
        if (fragment === undefined) throw new Error(`Unknown GraphQL fragment ${selection.name}.`);
        fieldsByKey(fragment, into, new Set([...seen, selection.name]));
      }
    }
    return into;
  };
  const select = (selections: readonly Selection[], value: unknown): unknown => {
    if (Array.isArray(value)) return value.map((item) => select(selections, item));
    if (typeof value !== 'object' || value === null) return value;
    const source = value as Readonly<Record<string, unknown>>;
    const out: Record<string, unknown> = {};
    for (const [key, children] of fieldsByKey(selections, new Map(), new Set())) {
      if (!(key in source)) continue;
      out[key] = children.length === 0 ? source[key] : select(children, source[key]);
    }
    return out;
  };
  return select(document.operations.flat(), data);
}
