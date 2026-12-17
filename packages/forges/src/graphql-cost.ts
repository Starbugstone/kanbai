/**
 * The cost of a GraphQL query as GitHub and GitLab compute it, from the query text alone. Used to
 * size the bundle queries of both adapters (tests assert their cost, the multi-repository reads
 * split their batches with it) and by the offline benchmark's mock servers, which refuse a query
 * over the limit as the forges do.
 *
 * - GitHub (https://docs.github.com/en/graphql/overview/rate-limits-and-node-limits-for-the-graphql-api):
 *   every connection asks `first` (or `last`) nodes for each node of its parent connection; the
 *   total over every connection must stay at or under 500,000.
 * - GitLab (https://docs.gitlab.com/api/graphql/#limits): an authenticated query may score at most
 *   250. Each field scores 1 plus its children, and a connection adds 1% of its score per item it
 *   asks (`first`, else the page size of 100: 100 items double it), as GitLab's `BaseField` does.
 *   KanbAI counts every field with arguments one more and every connection with that multiplier,
 *   whether GitLab backs it with a resolver or not, so its score is never below GitLab's.
 */

/** GitHub refuses a query that asks more nodes. */
export const GITHUB_NODE_LIMIT = 500_000;

/** GitLab refuses an authenticated query that scores more. */
export const GITLAB_COMPLEXITY_LIMIT = 250;

/** Largest page GitLab serves, and the size of a connection asked without `first`. */
const GITLAB_MAX_PAGE_SIZE = 100;

type Value =
  | { readonly kind: 'variable'; readonly name: string }
  | { readonly kind: 'number'; readonly value: number }
  | { readonly kind: 'boolean'; readonly value: boolean }
  | { readonly kind: 'other' }
  | { readonly kind: 'list'; readonly values: readonly Value[] }
  | { readonly kind: 'object'; readonly fields: ReadonlyMap<string, Value> };

interface Directive {
  readonly name: string;
  readonly args: ReadonlyMap<string, Value>;
}

type Selection =
  | {
      readonly kind: 'field';
      readonly name: string;
      /** The key of the field in the answer: its alias, else its name. */
      readonly key: string;
      readonly args: ReadonlyMap<string, Value>;
      readonly directives: readonly Directive[];
      readonly selections: readonly Selection[];
    }
  | { readonly kind: 'spread'; readonly name: string; readonly directives: readonly Directive[] }
  | {
      readonly kind: 'inline';
      readonly directives: readonly Directive[];
      readonly selections: readonly Selection[];
    };

interface Document {
  readonly operations: readonly (readonly Selection[])[];
  readonly fragments: ReadonlyMap<string, readonly Selection[]>;
}

interface Token {
  readonly kind: 'punct' | 'name' | 'number' | 'string';
  readonly value: string;
}

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < source.length) {
    const char = source.charAt(i);
    if (/[\s,]/.test(char) || char === '\uFEFF') {
      i += 1;
    } else if (char === '#') {
      while (i < source.length && source.charAt(i) !== '\n') i += 1;
    } else if (source.startsWith('...', i)) {
      tokens.push({ kind: 'punct', value: '...' });
      i += 3;
    } else if ('{}()[]:!$@=|&'.includes(char)) {
      tokens.push({ kind: 'punct', value: char });
      i += 1;
    } else if (source.startsWith('"""', i)) {
      const end = source.indexOf('"""', i + 3);
      if (end < 0) throw new Error('Unterminated block string in GraphQL query.');
      tokens.push({ kind: 'string', value: source.slice(i + 3, end) });
      i = end + 3;
    } else if (char === '"') {
      let j = i + 1;
      while (j < source.length && source.charAt(j) !== '"') j += source.charAt(j) === '\\' ? 2 : 1;
      if (j >= source.length) throw new Error('Unterminated string in GraphQL query.');
      tokens.push({ kind: 'string', value: source.slice(i + 1, j) });
      i = j + 1;
    } else {
      const name = /^[_A-Za-z][_0-9A-Za-z]*/.exec(source.slice(i));
      const number = /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(source.slice(i));
      if (name !== null) {
        tokens.push({ kind: 'name', value: name[0] });
        i += name[0].length;
      } else if (number !== null) {
        tokens.push({ kind: 'number', value: number[0] });
        i += number[0].length;
      } else {
        throw new Error(`Unexpected character "${char}" in GraphQL query.`);
      }
    }
  }
  return tokens;
}

/** A parser for GraphQL executable documents: enough of the grammar to measure a query. */
class Parser {
  readonly #tokens: Token[];
  #pos = 0;

  constructor(source: string) {
    this.#tokens = tokenize(source);
  }

  document(): Document {
    const operations: Selection[][] = [];
    const fragments = new Map<string, Selection[]>();
    while (this.#peek() !== undefined) {
      if (this.#is('punct', '{')) {
        operations.push(this.#selectionSet());
      } else if (this.#is('name', 'fragment')) {
        this.#next();
        const name = this.#name();
        this.#expectName('on');
        this.#name();
        this.#directives();
        fragments.set(name, this.#selectionSet());
      } else {
        this.#name(); // query, mutation or subscription
        if (this.#is('name')) this.#name();
        if (this.#is('punct', '(')) this.#skipBalanced('(', ')');
        this.#directives();
        operations.push(this.#selectionSet());
      }
    }
    return { operations, fragments };
  }

  #peek(): Token | undefined {
    return this.#tokens[this.#pos];
  }

  #next(): Token {
    const token = this.#tokens[this.#pos];
    if (token === undefined) throw new Error('Unexpected end of GraphQL query.');
    this.#pos += 1;
    return token;
  }

  #is(kind: Token['kind'], value?: string): boolean {
    const token = this.#peek();
    return token?.kind === kind && (value === undefined || token.value === value);
  }

  #expect(value: string): void {
    const token = this.#next();
    if (token.kind !== 'punct' || token.value !== value) {
      throw new Error(`Expected "${value}" in GraphQL query, found "${token.value}".`);
    }
  }

  #expectName(value: string): void {
    if (this.#name() !== value) throw new Error(`Expected "${value}" in GraphQL query.`);
  }

  #name(): string {
    const token = this.#next();
    if (token.kind !== 'name')
      throw new Error(`Expected a name in GraphQL query: "${token.value}".`);
    return token.value;
  }

  #skipBalanced(open: string, close: string): void {
    let depth = 0;
    do {
      const token = this.#next();
      if (token.kind === 'punct' && token.value === open) depth += 1;
      if (token.kind === 'punct' && token.value === close) depth -= 1;
    } while (depth > 0);
  }

  #directives(): Directive[] {
    const directives: Directive[] = [];
    while (this.#is('punct', '@')) {
      this.#next();
      const name = this.#name();
      const args = this.#is('punct', '(') ? this.#arguments() : new Map<string, Value>();
      directives.push({ name, args });
    }
    return directives;
  }

  #arguments(): Map<string, Value> {
    const args = new Map<string, Value>();
    this.#expect('(');
    while (!this.#is('punct', ')')) {
      const name = this.#name();
      this.#expect(':');
      args.set(name, this.#value());
    }
    this.#expect(')');
    return args;
  }

  #value(): Value {
    const token = this.#next();
    if (token.kind === 'punct' && token.value === '$') {
      return { kind: 'variable', name: this.#name() };
    }
    if (token.kind === 'number') return { kind: 'number', value: Number(token.value) };
    if (token.kind === 'punct' && token.value === '[') {
      const values: Value[] = [];
      while (!this.#is('punct', ']')) values.push(this.#value());
      this.#expect(']');
      return { kind: 'list', values };
    }
    if (token.kind === 'punct' && token.value === '{') {
      const fields = new Map<string, Value>();
      while (!this.#is('punct', '}')) {
        const name = this.#name();
        this.#expect(':');
        fields.set(name, this.#value());
      }
      this.#expect('}');
      return { kind: 'object', fields };
    }
    if (token.kind === 'name' && (token.value === 'true' || token.value === 'false')) {
      return { kind: 'boolean', value: token.value === 'true' };
    }
    if (token.kind === 'name' || token.kind === 'string') return { kind: 'other' };
    throw new Error(`Unexpected "${token.value}" in GraphQL query.`);
  }

  #selectionSet(): Selection[] {
    const selections: Selection[] = [];
    this.#expect('{');
    while (!this.#is('punct', '}')) selections.push(this.#selection());
    this.#expect('}');
    return selections;
  }

  #selection(): Selection {
    if (this.#is('punct', '...')) {
      this.#next();
      if (this.#is('name', 'on')) {
        this.#next();
        this.#name();
        const directives = this.#directives();
        return { kind: 'inline', directives, selections: this.#selectionSet() };
      }
      if (this.#is('name')) {
        const name = this.#name();
        return { kind: 'spread', name, directives: this.#directives() };
      }
      const directives = this.#directives();
      return { kind: 'inline', directives, selections: this.#selectionSet() };
    }
    const key = this.#name();
    let name = key;
    if (this.#is('punct', ':')) {
      this.#next();
      name = this.#name();
    }
    const args = this.#is('punct', '(') ? this.#arguments() : new Map<string, Value>();
    const directives = this.#directives();
    const selections = this.#is('punct', '{') ? this.#selectionSet() : [];
    return { kind: 'field', name, key, args, directives, selections };
  }
}

type Variables = Readonly<Record<string, unknown>>;

/** The page size a field asks with `first` or `last`, null when it has neither. */
function pageSize(
  args: ReadonlyMap<string, Value>,
  variables: Variables,
  unknown: number,
): number | null {
  const arg = args.get('first') ?? args.get('last');
  if (arg === undefined) return null;
  if (arg.kind === 'number') return arg.value;
  if (arg.kind === 'variable') {
    const value = variables[arg.name];
    return typeof value === 'number' ? value : unknown;
  }
  return unknown;
}

/** The fields of `selections`, fragments spread and inline fragments flattened. */
function fieldsOf(
  selections: readonly Selection[],
  fragments: ReadonlyMap<string, readonly Selection[]>,
  seen: ReadonlySet<string> = new Set(),
): Extract<Selection, { kind: 'field' }>[] {
  return selections.flatMap((selection) => {
    if (selection.kind === 'field') return [selection];
    if (selection.kind === 'inline') return fieldsOf(selection.selections, fragments, seen);
    const fragment = fragments.get(selection.name);
    if (fragment === undefined) throw new Error(`Unknown GraphQL fragment ${selection.name}.`);
    if (seen.has(selection.name)) throw new Error(`Cyclic GraphQL fragment ${selection.name}.`);
    return fieldsOf(fragment, fragments, new Set([...seen, selection.name]));
  });
}

/**
 * The nodes GitHub counts for `query`: for each connection, its `first` (or `last`) times the
 * nodes of every connection above it. A variable page size missing from `variables` counts 100,
 * the largest GitHub allows.
 */
export function githubNodeCount(query: string, variables: Variables = {}): number {
  const document = new Parser(query).document();
  const count = (selections: readonly Selection[], parents: number): number =>
    fieldsOf(selections, document.fragments).reduce((total, field) => {
      const size = pageSize(field.args, variables, 100);
      if (size === null) return total + count(field.selections, parents);
      const nodes = parents * size;
      return total + nodes + count(field.selections, nodes);
    }, 0);
  return document.operations.reduce((total, operation) => total + count(operation, 1), 0);
}

/** Whether a field is a connection: it asks a page, or selects `nodes` or `edges`. */
function isConnection(field: Extract<Selection, { kind: 'field' }>, size: number | null): boolean {
  return (
    size !== null ||
    field.selections.some(
      (child) => child.kind === 'field' && (child.name === 'nodes' || child.name === 'edges'),
    )
  );
}

/** The complexity KanbAI assumes GitLab gives `query`, never below GitLab's (see the top). */
export function gitlabComplexity(query: string, variables: Variables = {}): number {
  const document = new Parser(query).document();
  const score = (selections: readonly Selection[]): number =>
    fieldsOf(selections, document.fragments).reduce((total, field) => {
      let complexity = 1 + score(field.selections) + (field.args.size > 0 ? 1 : 0);
      const size = pageSize(field.args, variables, GITLAB_MAX_PAGE_SIZE);
      if (isConnection(field, size)) {
        const items = Math.min(size ?? GITLAB_MAX_PAGE_SIZE, GITLAB_MAX_PAGE_SIZE);
        complexity += complexity * items * 0.01;
      }
      return total + complexity;
    }, 0);
  return Math.ceil(document.operations.reduce((total, operation) => total + score(operation), 0));
}

/** `query` on one line, without the indentation that would only add bytes to every request. */
export function compactQuery(query: string): string {
  return query.replace(/\s+/g, ' ').trim();
}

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
 * conditions are not checked: the fields of every fragment are kept. For mock forges (tests, the
 * offline benchmark), so that an answer holds only what the query asks, as the forges answer.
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
    const source = new Map<string, unknown>(Object.entries(value));
    const out: Record<string, unknown> = {};
    for (const [key, children] of fieldsByKey(selections, new Map(), new Set())) {
      if (!source.has(key)) continue;
      out[key] = children.length === 0 ? source.get(key) : select(children, source.get(key));
    }
    return out;
  };
  return select(document.operations.flat(), data);
}
