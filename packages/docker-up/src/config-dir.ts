import path from 'node:path';
import { resolveUserConfigPath, type UserConfigPathContext } from '@kanbai/core';

export interface ConfigMount {
  readonly directory: string;
  readonly file: string;
}

export function resolveConfigMount(context: Required<UserConfigPathContext>): ConfigMount {
  const pathApi = context.platform === 'win32' ? path.win32 : path.posix;
  const explicit = context.env.KANBAI_CONFIG_DIR?.trim();
  if (explicit) {
    const directory = pathApi.resolve(explicit);
    return { directory, file: pathApi.join(directory, 'config.json') };
  }
  const file = resolveUserConfigPath(context);
  if (context.env.KANBAI_CONFIG?.trim()) {
    throw new Error(
      `KANBAI_CONFIG points at ${file}, but Docker mounts a whole folder and reads config.json in it. ` +
        'Set KANBAI_CONFIG_DIR to a folder that holds only the KanbAI configuration.',
    );
  }
  return { directory: pathApi.dirname(file), file };
}
