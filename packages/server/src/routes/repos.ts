import { FORGE_KINDS, MAX_UPLOAD_BYTES, refuse, repoName, unwrap } from '@kanbai/core';
import {
  InvalidRepoUrlError,
  parseRepoUrl,
  type RepoLocation,
  type Services,
} from '@kanbai/forges';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { errorBody } from '../errors.js';
import { validate } from '../validation.js';
import { followedRepo, repoHostPath } from './shared.js';

const followBody = z.strictObject({
  /** What the user pasted: `https://github.com/acme/api`, `git@host:group/web.git`, … */
  url: z.string(),
  /** Required for hosts other than github.com and gitlab.com. */
  forge: z.enum(FORGE_KINDS).optional(),
});

/** `multipart/form-data` with one file, in the field `file`. */
const uploadForm = z.strictObject({ file: z.instanceof(File, { message: 'Expected a file' }) });
/** Room for the multipart envelope around the file. */
const MULTIPART_OVERHEAD = 64 * 1024;
/** A blank name or null removes it. */
const renameBody = z.strictObject({ name: z.string().nullable() });
/** `?cached=true` reuses cached valid rules instead of re-reading every repo from the forge. */
const listReposQuery = z.strictObject({ cached: z.enum(['true', 'false']).optional() });

/** `/api/repos`: the followed repositories. */
export function repoRoutes(services: Services) {
  return (
    new Hono()
      .get('/', validate('query', listReposQuery), async (c) => {
        const cached = c.req.valid('query').cached === 'true';
        const repos = cached
          ? await services.repositories.listCached()
          : await services.repositories.list();
        return c.json({ repos });
      })
      // Followed repository references from the local configuration only: zero forge reads.
      .get('/followed', async (c) => {
        const config = await services.config.read();
        return c.json({ repos: config.repos });
      })
      // The display names only, from the configuration: no forge read, for every screen.
      .get('/names', async (c) => {
        const config = await services.config.read();
        const names = config.repos.flatMap((repo) => {
          const name = repoName(config, repo);
          return name === null ? [] : [{ host: repo.host, path: repo.path, name }];
        });
        return c.json({ names });
      })
      .post('/', validate('json', followBody), async (c) => {
        const { url, forge } = c.req.valid('json');
        const location = parseUrl(url);
        const { repo, rules, alreadyFollowed, labels } = unwrap(
          await services.repositories.follow({
            ...location,
            ...(forge === undefined ? {} : { forge }),
          }),
        );
        return c.json({ repo, rules, alreadyFollowed, labels }, alreadyFollowed ? 200 : 201);
      })
      .patch(
        '/:host/:path{.+}',
        validate('param', repoHostPath),
        validate('json', renameBody),
        async (c) => {
          const { host, path } = c.req.valid('param');
          const followed = await followedRepo(services, host, path);
          const { repo, name } = unwrap(
            await services.repositories.rename(followed, c.req.valid('json').name),
          );
          return c.json({ repo, name });
        },
      )
      // The users a task of the repository can be assigned to, for the New task dialog.
      .get('/:host/:path{.+}/users', validate('param', repoHostPath), async (c) => {
        const { host, path } = c.req.valid('param');
        const followed = await followedRepo(services, host, path);
        const { users } = unwrap(await services.taskWorkflow.listAssignableUsers(followed));
        return c.json({ users });
      })
      // Stores a file in the repository's uploads on the forge (GitLab only), for a description
      // to link: `{ file: { name, url, markdown } }`.
      .post(
        '/:host/:path{.+}/uploads',
        bodyLimit({
          maxSize: MAX_UPLOAD_BYTES + MULTIPART_OVERHEAD,
          onError: (c) =>
            c.json(
              errorBody(
                'file-too-large',
                `The file is too large: files are limited to ${String(MAX_UPLOAD_BYTES / (1024 * 1024))} MB.`,
                { maxSize: MAX_UPLOAD_BYTES },
              ),
              413,
            ),
        }),
        validate('param', repoHostPath),
        validate('form', uploadForm),
        async (c) => {
          const { host, path } = c.req.valid('param');
          const followed = await followedRepo(services, host, path);
          const { file } = c.req.valid('form');
          const { file: uploaded } = unwrap(
            await services.taskWrites.uploadFile(followed, {
              name: file.name,
              content: new Uint8Array(await file.arrayBuffer()),
              ...(file.type === '' ? {} : { contentType: file.type }),
            }),
          );
          return c.json({ file: uploaded }, 201);
        },
      )
      .delete('/:host/:path{.+}', validate('param', repoHostPath), async (c) => {
        const { host, path } = c.req.valid('param');
        const followed = await followedRepo(services, host, path);
        const { repo } = unwrap(await services.repositories.unfollow(followed));
        services.taskReads.invalidate(repo);
        return c.json({ repo });
      })
  );
}

function parseUrl(url: string): RepoLocation {
  try {
    return parseRepoUrl(url);
  } catch (error) {
    if (error instanceof InvalidRepoUrlError) {
      return refuse({
        ok: false,
        code: 'invalid-repo-url',
        message: error.message,
        details: { input: error.input },
      });
    }
    throw error;
  }
}
