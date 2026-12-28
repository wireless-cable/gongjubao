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
 * The user information of a URL: up to the last `@` before the path, because git takes a password with a raw `@` in it
 * (`user:p@ss@host`). The user ends at the first `:`.
 *
 * A password with a raw `/` or a space goes up to the next `@` of the line. It is known by what comes after the `:`, which is
 * no port. Its length has a limit, so that a line of many addresses is read in linear time.
 *
 * The scheme has every character of a scheme before the `:`, also in front of its first letter (`1https:`), and starts where
 * none comes before it: a long run of letters is scanned once, not once from each letter.
 */
const URL_USERINFO = /(?<![a-zA-Z0-9+.-])([a-zA-Z0-9+.-]+:\/\/)([^/\s]*|[^:/\s[]*:(?!\d*(?:[/\s?#'"]|$))[^\r\n]{0,256}?(?:@[^/\s]*)?)@/g;

/** The transports that sign in with a key: the user (`git`) is a login name, never a secret. */
const SSH_SCHEME = /(?:^|[+.])ssh(?:\+git)?:\/\/$/i;

/**
 * A user that is a name, or an e-mail address. The tokens of the known hosts have 20 characters or more, so a longer
 * word without the form of an address is taken for a token.
 */
const USER_NAME = /^(?:[A-Za-z0-9][A-Za-z0-9._-]{0,18}|[A-Za-z0-9._+-]+(?:@|%40)[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)$/;

/** Fixed words that hosts take in the place of a password when the token is the user. */
const PLACEHOLDER = /^(?:|x|x-oauth-basic|x-access-token|oauth2|none|unused|git)$/i;

/**
 * User information as shown. The user is kept when it is a name, as it says which identity was refused; the password never
 * is. The user is masked when it looks like a token, or when it is the only secret: a password that is empty or a fixed word.
 */
function shownUserinfo(scheme: string, userinfo: string): string {
  const colon = userinfo.indexOf(':');
  const user = colon < 0 ? userinfo : userinfo.slice(0, colon);
  const password = colon < 0 ? undefined : userinfo.slice(colon + 1);
  const named = user === '' || SSH_SCHEME.test(scheme)
    || (USER_NAME.test(user) && user.search(TOKEN_PREFIXES) < 0 && (password === undefined || !PLACEHOLDER.test(password)));
  return `${named ? user : MASK}${password === undefined ? '' : `:${MASK}`}`;
}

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
const TOKEN_PARAMS = /(\b(?:(?:\w{1,32}_)?(?:token|secret|password|passwd)|api_?key|sig)=)([^&\s#'"]+)/gi;
const TOKEN_PREFIXES = /\b(ghp_|gho_|ghu_|ghs_|ghr_|github_pat_|gl(?:pat|dt|rt|cbt|ptt|ft|imt|agent|oas|soat|ffct)-|ATBB|ATCTT)[A-Za-z0-9_=-]+/g;

/**
 * A netrc-style `password <secret>`, which is how git's credential helpers spell it in
 * their diagnostics.
 */
const NETRC_PASSWORD = /(\bpassword\s+)(\S+)/gi;

/**
 * The secrets of the URLs in `text`, for a message or a page: the patterns of `redact` that match only in an address or
 * a token, so that a sentence with the word "password" stays as it is.
 */
export function redactUrls(text: string): string {
  return text
    .replace(URL_USERINFO, (_m, scheme: string, userinfo: string) => `${scheme}${shownUserinfo(scheme, userinfo)}@`)
    .replace(TOKEN_PARAMS, (_m, head: string) => `${head}${MASK}`)
    .replace(TOKEN_PREFIXES, (_m, prefix: string) => `${prefix}${MASK}`);
}

/**
 * The URL that the user means by `typed`, edited from `redactUrls(original)`: the user information that was masked is
 * put back when it was not changed. Null when a mask is still in it, as git would get `***`.
 */
export function editedUrl(typed: string, original: string): string | null {
  const head = (url: string): string => { const [found] = url.matchAll(URL_USERINFO); return found?.index === 0 ? found[0] : ''; };
  const shown = redactUrls(original);
  if (typed === shown) return original;
  const url = head(shown) !== '' && head(shown) !== head(original) && typed.startsWith(head(shown))
    ? head(original) + typed.slice(head(shown).length) : typed;
  return url.includes(MASK) ? null : url;
}

/**
 * One argument of a command: the secrets of an address and of a header. The patterns for git's own sentences
 * (`password <secret>`) are not for it: a folder `password manager` or a commit message would be another one.
 */
export function redactArgument(arg: string): string {
  return redactUrls(arg
    .replace(AUTH_HEADER, (_m, head: string) => `${head}${MASK}`)
    .replace(EXTRA_HEADER, (_m, head: string) => `${head}${MASK}`)
    .replace(KEY_HEADERS, (_m, head: string) => `${head}${MASK}`));
}

export function redact(text: string): string {
  return redactArgument(text
    .replace(FLAG_VALUES, (_m, flag: string) => `${flag}${MASK}`)
    .replace(NETRC_PASSWORD, (_m, head: string) => `${head}${MASK}`));
}

/** An address at the end of a text that is not complete: its user information can go on in what comes next. */
const OPEN_ADDRESS = /(?<![a-zA-Z0-9+.-])[a-zA-Z0-9+.-]+:\/\/[^/\s]*$/;

/** Where the last address of a text that is not complete starts, when its `@` can still come; the length when there is none. */
export function openAddressAt(text: string): number {
  // Only the last word can be one, and a search from each `:` of a long text would not be linear.
  const word = Math.max(text.lastIndexOf(' '), text.lastIndexOf('\n'), text.lastIndexOf('\t'), text.lastIndexOf('\r')) + 1;
  const found = OPEN_ADDRESS.exec(text.slice(word));
  return found ? word + found.index : text.length;
}

/** Longer than any address: what ends a text this way is not shown. */
const ADDRESS_MAX = 1000;

/** `text` that can end in the middle of an address: with no `@`, a `:` that starts no port is taken for the start of a password. */
export function redactCut(text: string): string {
  const at = openAddressAt(text);
  const address = text.slice(at);
  return redact(text.slice(0, at)) + (address.length > ADDRESS_MAX ? MASK
    : redact(address).replace(/^([^:]+:\/\/[^:@]*):(?!\d*$)[^@]*$/, `$1:${MASK}`));
}

/** Redact each argument, then join for display. Never used to build a real argv. */
export function redactCommandLine(executable: string, args: readonly string[]): string {
  const quoted = args.map((arg) => (/\s/.test(arg) ? JSON.stringify(arg) : arg));
  return redact([executable, ...quoted].join(' '));
}
