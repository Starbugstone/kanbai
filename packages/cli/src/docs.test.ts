import { readFile } from 'node:fs/promises';
import { beforeAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { readAgentGuide, runCli } from './index.js';

/*
 * README.md, docs/cli.md, docs/agent-guide.md and skills/kanbai/SKILL.md against `kanbai --help`: the commands and flags they show
 * are the ones the help lists, read from the help text itself.
 */

/** Flags every command has: not repeated in the docs. */
const COMMON_FLAGS = ['--json', '--help'];

async function help(path: readonly string[]): Promise<string> {
  let stdout = '';
  const code = await runCli([...path, '--help'], {
    stdout: (text) => (stdout += text),
    stderr: () => undefined,
    env: {},
    cwd: '.',
  });
  expect(code).toBe(0);
  return stdout;
}

/** Lines of a `Commands:` or `Options:` section, continuation lines included. */
function section(text: string, title: string): string[] {
  const lines = text.split('\n');
  const start = lines.indexOf(`${title}:`);
  if (start === -1) return [];
  const end = lines.findIndex((line, index) => index > start && !line.startsWith(' '));
  return lines.slice(start + 1, end === -1 ? undefined : end);
}

/** Leaf commands (`repo add`, `list`, `help`) and their long flags, as `--help` lists them. */
async function helpCommands(path: string[] = []): Promise<Map<string, Set<string>>> {
  const text = await help(path);
  const commands = new Map<string, Set<string>>();
  const names = section(text, 'Commands')
    .map((line) => /^ {2}([a-z][\w-]*)/.exec(line)?.[1])
    .filter((name): name is string => name !== undefined);
  if (names.length === 0) {
    const flags = section(text, 'Options').flatMap((line) => {
      const flag = /^ {2}(?:-\w, )?(--[\w-]+)/.exec(line)?.[1];
      return flag === undefined ? [] : [flag];
    });
    commands.set(path.join(' '), new Set(flags));
    return commands;
  }
  for (const name of names) {
    for (const [command, flags] of await helpCommands([...path, name])) {
      commands.set(command, flags);
    }
  }
  return commands;
}

/**
 * The command a `kanbai …` snippet runs (longest known prefix of its words), its flags, and its
 * first word: an empty command is the program itself only when that word is a flag or missing.
 */
function parseSnippet(
  snippet: string,
  known: ReadonlyMap<string, unknown>,
): { command: string; flags: string[]; first: string | undefined } {
  const words = snippet.trim().split(/\s+/).slice(1);
  let command = '';
  for (const word of words) {
    const candidate = command === '' ? word : `${command} ${word}`;
    if (![...known.keys()].some((name) => name === candidate || name.startsWith(`${candidate} `))) {
      break;
    }
    command = candidate;
  }
  return { command, flags: snippet.match(/--[a-z][\w-]*/g) ?? [], first: words[0] };
}

/** `kanbai ` as a command, not in `Rezouce/kanbai --skill` or `./kanbai-1.0.tgz`. */
const KANBAI = /(?<![\w./-])kanbai /;

/** Every `kanbai …` command of a Markdown file: in code spans and in code blocks. */
function snippets(markdown: string): string[] {
  const found: string[] = [];
  const withoutBlocks = markdown.replace(/```[^\n]*\n([\s\S]*?)```/g, (_, block: string) => {
    // A line ending in `\` goes on.
    for (const line of block.replace(/\\\n/g, ' ').split('\n')) {
      const start = line.search(KANBAI);
      // The comment of a shell line is not part of the command.
      if (start !== -1) found.push(line.slice(start).replace(/\s#\s.*$/, ''));
    }
    return '';
  });
  for (const match of withoutBlocks.matchAll(/`([^`\n]+)`/g)) {
    const code = match[1] ?? '';
    // `kanbai block <ref> --reason <text>` / `kanbai unblock <ref>`: several commands in one span.
    for (const part of code.split(new RegExp(`(?=${KANBAI.source})`))) {
      if (/^kanbai( |$)/.test(part)) found.push(part);
    }
  }
  return found;
}

let commands: Map<string, Set<string>>;
let programFlags: Set<string>;

beforeAll(async () => {
  commands = await helpCommands();
  programFlags = new Set(
    section(await help([]), 'Options').flatMap((line) => line.match(/--[\w-]+/g) ?? []),
  );
});

describe('docs/cli.md', () => {
  /** `### \`kanbai …\`` headings: the command and the flags each one documents. */
  async function documented(): Promise<Map<string, Set<string>>> {
    const markdown = await readFile(new URL('../../../docs/cli.md', import.meta.url), 'utf8');
    const result = new Map<string, Set<string>>();
    for (const heading of markdown.split('\n').filter((line) => line.startsWith('### `kanbai'))) {
      for (const snippet of snippets(heading.slice(4))) {
        const { command, flags } = parseSnippet(snippet, commands);
        result.set(command, new Set([...(result.get(command) ?? []), ...flags]));
      }
    }
    return result;
  }

  it('has one section per command of kanbai --help', async () => {
    expect([...(await documented()).keys()].sort()).toEqual([...commands.keys()].sort());
  });

  it('lists in its headings the flags kanbai --help gives each command', async () => {
    for (const [command, flags] of await documented()) {
      const expected = [...(commands.get(command) ?? [])].filter(
        (flag) => !COMMON_FLAGS.includes(flag),
      );
      expect([...flags].sort(), `kanbai ${command}`).toEqual(expected.sort());
    }
  });
});

describe.each([
  ['README.md', () => readFile(new URL('../../../README.md', import.meta.url), 'utf8')],
  ['docs/cli.md', () => readFile(new URL('../../../docs/cli.md', import.meta.url), 'utf8')],
  ['docs/agent-guide.md', readAgentGuide],
  [
    'skills/kanbai/SKILL.md',
    () => readFile(new URL('../../../skills/kanbai/SKILL.md', import.meta.url), 'utf8'),
  ],
  [
    'skills/kanbai-poker/SKILL.md',
    () => readFile(new URL('../../../skills/kanbai-poker/SKILL.md', import.meta.url), 'utf8'),
  ],
])('%s', (_, read) => {
  it('uses only commands and flags kanbai --help lists', async () => {
    const found = snippets(await read());
    expect(found.length).toBeGreaterThan(0);
    for (const snippet of found) {
      const { command, flags, first } = parseSnippet(snippet, commands);
      // `kanbai --help`, `kanbai -v`: the program. `kanbai finish <ref>`: an unknown command.
      const program = command === '' && (first === undefined || first.startsWith('-'));
      expect(command !== '' || program, `unknown command: ${snippet}`).toBe(true);
      const allowed =
        command === ''
          ? programFlags
          : new Set([...(commands.get(command) ?? []), ...COMMON_FLAGS]);
      expect(command === '' || commands.has(command), `unknown command: ${snippet}`).toBe(true);
      for (const flag of flags) {
        expect(allowed.has(flag), `${flag} in: ${snippet}`).toBe(true);
      }
    }
  });
});

describe('docs/agent-guide.md', () => {
  it('shows every command an agent runs on a task', async () => {
    const used = new Set(
      snippets(await readAgentGuide()).map((snippet) => parseSnippet(snippet, commands).command),
    );
    for (const command of ['list', 'get', 'start', 'comment', 'block', 'unblock', 'create']) {
      expect(used, command).toContain(command);
    }
  });
});

describe('skills/kanbai/SKILL.md', () => {
  it('has the frontmatter agents load it by, and points them at kanbai help agents', async () => {
    const markdown = await readFile(
      new URL('../../../skills/kanbai/SKILL.md', import.meta.url),
      'utf8',
    );
    // Agents read the frontmatter as YAML: a `: ` in the description would break it.
    const frontmatter = /^---\n([\s\S]*?)\n---\n/.exec(markdown.replace(/\r\n/g, '\n'))?.[1];
    expect(frontmatter).toBeDefined();
    const fields = parse(frontmatter ?? '') as { name?: unknown; description?: unknown };
    expect(fields.name).toBe('kanbai');
    expect(typeof fields.description === 'string' && fields.description.trim() !== '').toBe(true);
    expect(snippets(markdown)).toContain('kanbai help agents');
  });
});

describe('skills/kanbai-poker/SKILL.md', () => {
  it('has the frontmatter agents load it by, and points them at kanbai help agents', async () => {
    const markdown = await readFile(
      new URL('../../../skills/kanbai-poker/SKILL.md', import.meta.url),
      'utf8',
    );
    const frontmatter = /^---\n([\s\S]*?)\n---\n/.exec(markdown.replace(/\r\n/g, '\n'))?.[1];
    const fields = parse(frontmatter ?? '') as { name?: unknown; description?: unknown };
    expect(fields.name).toBe('kanbai-poker');
    expect(typeof fields.description === 'string' && fields.description.trim() !== '').toBe(true);
    expect(snippets(markdown)).toContain('kanbai help agents');
  });
});

describe('docs/agent-guide.md scrum poker', () => {
  it('shows every command an AI player runs at the table', async () => {
    const used = new Set(
      snippets(await readAgentGuide()).map((snippet) => parseSnippet(snippet, commands).command),
    );
    for (const command of ['poker join', 'poker wait', 'poker vote', 'poker leave']) {
      expect(used, command).toContain(command);
    }
  });
});
