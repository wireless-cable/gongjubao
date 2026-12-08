/**
 * Credential redaction for anything written to the Git console (REQ-GIT-023).
 *
 * REQ-GIT-023 says "the Git console **or telemetry**", and there is no telemetry — no
 * reporter, no transport, not even a setting. The console is therefore the
 * whole of the surface this protects, which makes it more important rather than less: it is
 * the only place a credential could reach a human by accident.
 *
 * Applied to command lines *and* to git's own output: a remote URL with credentials in
 * it comes back in stderr on a failed push just as readily as it goes out in argv.
 */

const MASK = '***';

/**
 * `scheme://user:secret@host` → `scheme://user:***@host`. Up to the last `@` before the path, because
 * git takes a password with a raw `@` in it: `user:p@ss@host` would leave `ss` showing. The user may hold
 * a raw `@` too (`me@example.com:secret@host`); it ends at the first `:`.
 *
 * A scheme starts only where no scheme character comes before it, so a long run of letters is scanned
 * once, not once from each letter.
 *
 * The user is kept because it is diagnostic — knowing *which* identity was rejected is
 * the point of the log line — while the secret never is.
 */
const URL_CREDENTIALS = /(?<![a-zA-Z0-9+.-])([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^/\s:]+):([^/\s]*)@/g;

/**
 * A single userinfo component with no colon, as in `https://ghp_xxx@host/repo.git`.
 * Git accepts a bare token there, so it is a credential and not a username. The `@` must be the last
 * one before the path, so the user of `me@example.com:***@host` is not read as a token.
 */
const URL_BARE_TOKEN = /(?<![a-zA-Z0-9+.-])([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^/\s:]+)@(?=[^/\s@]*(?:[/\s]|$))/g;

/** Secrets that arrive as an argument value rather than inside a URL. */
const FLAG_VALUES = /(--(?:password|token|access-token)[= ])(\S+)/gi;

/**
 * An HTTP authorization header, wherever it appears.
 *
 * `Authorization: Basic <base64 of user:password>` is a credential in one hop, and this
 * is the shape credentials take once they leave the URL: `-c http.extraHeader=…` on the
 * command line, and git's own `GIT_TRACE_CURL` output on stderr. The scheme, any scheme, is kept —
 * knowing it was Basic rather than Bearer is diagnostic — and the value never is.
 *
 * A header value runs to the end of the line, or to the `"` that closes a quoted argument of
 * `redactCommandLine`: `AWS4-HMAC-SHA256 Credential=…, Signature=…` is one value with spaces in it.
 */
const HEADER_VALUE = String.raw`([^\r\n"]+)`;
const AUTH_HEADER = new RegExp(String.raw`(\bAuthorization:[ \t]*(?:[A-Za-z0-9-]+[ \t]+(?=[^\s"]))?)` + HEADER_VALUE, 'gi');

/**
 * Any other credential header: the value of every `http.extraHeader` but Authorization (which
 * keeps its scheme above), and the headers that carry a key or a session (`PRIVATE-TOKEN: glpat-…`,
 * `X-Api-Key`, `Cookie`). A cookie's further `; name=value` pairs go too.
 */
const EXTRA_HEADER = new RegExp(String.raw`(extraheader[ \t]*=[ \t]*(?!authorization:)[A-Za-z0-9-]+:[ \t]*)` + HEADER_VALUE, 'gi');

/**
 * A header name starts only where no name, path or address character comes before it: not inside
 * `a-b-x-key` and not as the user of `https://x-access-token:…@host`, whose host and path must stay.
 * The `X-` name is bounded, so a line of `x-key-x-key-…` costs linear time, not cubic.
 */
const KEY_HEADERS = new RegExp(
  String.raw`((?<![\w/.@-])(?:PRIVATE-TOKEN|JOB-TOKEN|Cookie|Set-Cookie|Proxy-Authorization|X-[A-Za-z0-9-]{0,48}?(?:Key|Token|Auth)[A-Za-z0-9-]{0,48}):[ \t]*)`
    + HEADER_VALUE,
  'gi',
);

/** A token or a password in a query string or a message (`?access_token=…`, `password=…`), and the well-known token prefixes. */
const TOKEN_PARAMS = /(\b(?:access_token|private_token|token|api_key|apikey|password|passwd)=)([^&\s#'"]+)/gi;
const TOKEN_PREFIXES = /\b(ghp_|gho_|ghu_|ghs_|ghr_|github_pat_|glpat-)[A-Za-z0-9_-]+/g;

/**
 * A netrc-style `password <secret>`, which is how git's credential helpers spell it in
 * their diagnostics.
 */
const NETRC_PASSWORD = /(\bpassword\s+)(\S+)/gi;

export function redact(text: string): string {
  return text
    .replace(URL_CREDENTIALS, (_m, scheme: string, user: string) => `${scheme}${user}:${MASK}@`)
    .replace(URL_BARE_TOKEN, (_m, scheme: string) => `${scheme}${MASK}@`)
    .replace(FLAG_VALUES, (_m, flag: string) => `${flag}${MASK}`)
    .replace(AUTH_HEADER, (_m, head: string) => `${head}${MASK}`)
    .replace(NETRC_PASSWORD, (_m, head: string) => `${head}${MASK}`)
    .replace(EXTRA_HEADER, (_m, head: string) => `${head}${MASK}`)
    .replace(KEY_HEADERS, (_m, head: string) => `${head}${MASK}`)
    .replace(TOKEN_PARAMS, (_m, head: string) => `${head}${MASK}`)
    .replace(TOKEN_PREFIXES, (_m, prefix: string) => `${prefix}${MASK}`);
}

/** Redact each argument, then join for display. Never used to build a real argv. */
export function redactCommandLine(executable: string, args: readonly string[]): string {
  const quoted = args.map((arg) => (/\s/.test(arg) ? JSON.stringify(arg) : arg));
  return redact([executable, ...quoted].join(' '));
}
