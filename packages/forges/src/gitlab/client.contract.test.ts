import { describeForgeContract } from '@kanbai/core/test/forge-contract';
import { gitlabClientWith } from '../../test/gitlab-world.js';

// The contract world on a self-managed host, served from recorded GitLab responses. Recorded
// fixtures answer every read with the world as recorded, so writes are checked on what they
// return (readsBackWrites: false). No case is skipped.
describeForgeContract('GitLab adapter (recorded fixtures)', {
  createClient: () => gitlabClientWith().client,
});
