/**
 * Whether commits will be signed (REQ-CMT-047).
 *
 * Both formats git supports are treated the same way. `gpg.format` selects between them
 * and nothing else changes, so special-casing one would only create a path the other
 * never exercises.
 */

import { message, type Message } from '../l10n/message';

type SigningFormat = 'openpgp' | 'ssh' | 'x509';

interface SigningStatus {
  enabled: boolean;
  format: SigningFormat;
  /** The configured key, where git names one. */
  key: string | null;
  /** The specification's verified phrasing shape. */
  /** A pattern the adapter localises (REQ-A11Y-020). */
  message: Message;
  /** The git setting a user would change, for the link REQ-CMT-047 asks for. */
  setting: string;
}

const FORMAT_LABEL: Record<SigningFormat, string> = {
  openpgp: 'GPG',
  ssh: 'SSH',
  x509: 'X.509',
};

/**
 * Derive the status from the effective git configuration.
 *
 * Read from git rather than shadowed in an extension setting: REQ-SET-012 lists
 * `commit.gpgsign` and `gpg.format` as git's own, so changing them externally must be
 * reflected without touching anything here.
 */
export function signingStatus(config: {
  gpgsign: string | null;
  format: string | null;
  signingKey: string | null;
}): SigningStatus {
  const enabled = config.gpgsign?.trim().toLowerCase() === 'true';
  const raw = (config.format ?? 'openpgp').trim().toLowerCase();
  const format: SigningFormat = raw === 'ssh' ? 'ssh' : raw === 'x509' ? 'x509' : 'openpgp';
  const key = config.signingKey?.trim() || null;
  const label = FORMAT_LABEL[format];

  return {
    enabled,
    format,
    key,
    message: enabled
      ? key
        ? message('Commits are signed with {0} key: {1}', label, key)
        : message('Commits are signed with {0}', label)
      : message('Commit signing with {0} key is not configured', label),
    setting: enabled ? 'user.signingkey' : 'commit.gpgsign',
  };
}

/** One `git config --get` per value, so an unset key is distinguishable from an empty one. */
export const SIGNING_KEYS = ['commit.gpgsign', 'gpg.format', 'user.signingkey'] as const;
