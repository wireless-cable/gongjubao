import { WRITE_TEXT, WRITE_TEXT_ID } from '../core/diff/write-guard';
import { scriptPayload } from '../core/log/csp';
import { localise } from '../l10n';

/** The busy indicator's words, localised, as the element the diff and merge pages read them from. */
export function writeTextElement(): string {
  const text = Object.fromEntries(Object.entries(WRITE_TEXT).map(([key, value]) => [key, localise(value)]));
  return `<script type="application/json" id="${WRITE_TEXT_ID}">${scriptPayload(text)}</script>`;
}

/** One of the busy indicator's words, localised, for the host's `busy` messages. */
export const writeWord = (key: keyof typeof WRITE_TEXT): string => localise(WRITE_TEXT[key]);
