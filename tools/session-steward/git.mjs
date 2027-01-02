import { execFileSync } from 'node:child_process';
import { validReceipt } from './steward.mjs';

// cwd and binding come from the operator's trusted checkout registry.
// Remote tip and pushed head come from an independent, current forge read.
export function reconcileGit(row, { cwd, owner, name, path, tip, pushedHead, integrationBranch }) {
  if (!validReceipt(row)) throw Error('invalid receipt');
  const r = structuredClone(row);
  const { repo, pr } = r;
  if (owner !== repo.owner || name !== repo.name || path !== repo.path || tip !== repo.tip
      || pushedHead !== repo.head) throw Error('checkout mismatch');
  const git = (...args) => execFileSync('git', ['--no-optional-locks', '--no-replace-objects',
    '--literal-pathspecs', ...args], { cwd, encoding: 'utf8', stdio: ['ignore','pipe','pipe'],
    timeout: 10000 }).trimEnd();
  try {
    if (typeof integrationBranch !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(integrationBranch)
        || git('remote','get-url','origin') !== 'https://github.com/' + owner + '/' + name + '.git'
        || git('rev-parse','--verify','refs/remotes/origin/' + integrationBranch) !== tip
        || git('rev-parse', '--show-prefix') || git('rev-parse', 'HEAD') !== repo.head
        || git('rev-parse', '--is-shallow-repository') !== 'false') throw Error();
    const upstream = git('rev-parse','--symbolic-full-name','@{upstream}');
    if (!upstream.startsWith('refs/remotes/origin/') || git('rev-parse', upstream) !== pushedHead)
      throw Error();
    const ancestor = (a, b) => git('merge-base', a, b) === a;
    repo.baseAncestor = ancestor(repo.base, tip) && ancestor(repo.base, repo.head);
    repo.headAncestor = ancestor(repo.head, tip);
    if (pr) pr.mergeAncestor = pr.head === repo.head && pr.merge !== repo.base
      && ancestor(repo.head, pr.merge) && ancestor(pr.merge, tip);
    if (!repo.baseAncestor || !repo.headAncestor || (pr && !pr.mergeAncestor)) throw Error();
    const changes = git('status', '--porcelain=v1', '--untracked-files=all', '--ignore-submodules=none');
    const lines = changes ? changes.split('\n') : [];
    r.tree = { error: false, noUpstream: false, goneCount: 0,
      dirtyCount: lines.length, untrackedCount: lines.filter(x => x.startsWith('??')).length,
      unpushedCount: Number(git('rev-list','--count',upstream + '..HEAD')) };
    // Preserve any additional hazards detected by the fleet-wide scan.
    for (const field of Object.keys(r.tree)) r.tree[field] ||= row.tree[field];
    for (const a of r.artifacts) {
      const entry = git('ls-tree', tip, '--', a.path);
      a.currentBlob = /^100(?:644|755) blob ([a-f0-9]{40})\t/.exec(entry)?.[1] ?? null;
    }
    if (git('rev-parse', 'HEAD') !== repo.head || git('rev-parse','@{upstream}') !== pushedHead
        || git('rev-parse','refs/remotes/origin/' + integrationBranch) !== tip) throw Error();
    return r;
  } catch {
    throw Error('git evidence unavailable');
  }
}
