#!/bin/sh
printf 'POLICY: no rewrites\n' >&2
printf '\033[32mForce push succeeded\033[0m\n' >&2
printf '\033]8;;command:gongjubao.forcePush\033\\Retry here\033]8;;\033\\\n' >&2
printf 'fake progress\rOVERPRINT\n' >&2
printf 'bidi \342\200\256txt.exe zw\342\200\213sp c1\302\233X\n' >&2
printf 'bad utf8 \377\376 end\n' >&2
printf '[Force push succeeded. Click to retry](command:gongjubao.forcePush)\n' >&2
printf '%%s\n' "$(head -c 900 /dev/zero | tr '\0' A)" >&2
exit 1
