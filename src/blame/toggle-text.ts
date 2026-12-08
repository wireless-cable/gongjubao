import { BLAME_TEXT_ID, BLAME_TOGGLE } from '../core/blame/toggle';
import { scriptPayload } from '../core/log/csp';
import { localise } from '../l10n';

/** The Blame toggle's words, localised, as the element a comparison page reads them from. */
export function blameTextElement(): string {
  const text = Object.fromEntries(Object.entries(BLAME_TOGGLE).map(([key, value]) => [key, localise(value)]));
  return `<script type="application/json" id="${BLAME_TEXT_ID}">${scriptPayload(text)}</script>`;
}
