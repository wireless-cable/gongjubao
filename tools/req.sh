#!/usr/bin/env bash
# Print one work package's requirement blocks from the specification.
#
#   tools/req.sh REQ-LOG-115     -> that one requirement
#   tools/req.sh CMT 050 058     -> REQ-CMT-050 .. REQ-CMT-058
#   tools/req.sh RWR 060 063     -> REQ-RWR-060 .. REQ-RWR-063
#
# Exists so a session reads ~4 KB instead of the whole specification (REQUIREMENTS.md and
# docs/requirements/).
set -euo pipefail

# One requirement by its ID, `tools/req.sh REQ-LOG-115`, is the range of one.
if [ $# -eq 1 ] && [[ "$1" =~ ^REQ-([A-Z0-9]+)-([0-9]{3})$ ]]; then
  set -- "${BASH_REMATCH[1]}" "${BASH_REMATCH[2]}" "${BASH_REMATCH[2]}"
fi

if [ $# -ne 3 ]; then
  echo "usage: tools/req.sh REQ-AREA-NNN | AREA LOW HIGH   (e.g. tools/req.sh REQ-LOG-115, tools/req.sh CMT 050 058)" >&2
  exit 2
fi

# The specification is REQUIREMENTS.md and the sections moved out of it whole
# (docs/requirements/). SPEC names one file instead, for a test or another copy.
root="$(dirname "$0")/.."
if [ -n "${SPEC:-}" ]; then
  specs=("$SPEC")
else
  specs=("$root/REQUIREMENTS.md" "$root/docs/requirements/field-batches.md")
fi
for spec in "${specs[@]}"; do
  [ -f "$spec" ] || { echo "specification not found: $spec" >&2; exit 1; }
done

# A requirement block may embed an unquoted table or list with blank lines around it, so
# a blank line ends the block only once its **Tests:** line has been printed. Ending at
# the first blank line silently truncates exactly the requirements that carry a table.
awk -v area="$1" -v lo="$2" -v hi="$3" '
  /^> \*\*REQ-/ {
    if (match($0, /REQ-([A-Z0-9]+)-([0-9]{3})/)) {
      id = substr($0, RSTART, RLENGTH); split(id, p, "-")
      f = (p[2] == area && p[3]+0 >= lo+0 && p[3]+0 <= hi+0)
      seen_tests = 0
    }
  }
  /^#/ { f = 0 }
  /^$/ { if (seen_tests) f = 0; next }
  /^> \*\*Tests:\*\*/ { if (f) seen_tests = 1 }
  f
' "${specs[@]}"
