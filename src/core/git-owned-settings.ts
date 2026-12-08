/**
 * Settings git owns, which this extension must read rather than shadow (REQ-SET-012).
 *
 * Declaring an extension setting with the same meaning as one of these would create a
 * second source of truth that silently disagrees with `git config`.
 */
export const GIT_OWNED_SETTINGS = [
  'user.name',
  'user.email',
  'commit.template',
  'commit.gpgsign',
  'gpg.format',
  'pull.rebase',
  'core.autocrlf',
  'blame.ignoreRevsFile',
] as const;
