import { describeForgeContract } from '@kanbai/core/test/forge-contract';
import { githubForgeWith } from '../../test/github-world.js';

// Recorded fixtures answer every read with the world as recorded, so writes are checked on
// what they return (readsBackWrites: false). No case is skipped.
describeForgeContract('GitHub adapter (recorded fixtures)', {
  createClient: () => githubForgeWith().client,
});
