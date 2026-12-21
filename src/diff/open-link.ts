import * as vscode from 'vscode';
import { linkAt } from '../core/diff/links';
import { openUrl } from '../history/remote';

/** VS Code's question and its trusted domains read the address with `Uri`: it must name the server that opens. */
function sameServer(url: string): boolean {
  const { href, host } = new URL(url);
  return vscode.Uri.parse(href).authority.toLowerCase() === host;
}

/**
 * A diff or merge page's `{ kind|type: 'openLink', url }`: opened when it is an http or https address as
 * `linkAt` gives one, whole, and dropped otherwise. The address is text of a compared file, so nothing the page
 * says about it is trusted. True when the message was one.
 */
export function receiveOpenLink(raw: unknown): boolean {
  if (typeof raw !== 'object' || raw === null) return false;
  const { kind, type, url } = raw as { kind?: unknown; type?: unknown; url?: unknown };
  if (kind !== 'openLink' && type !== 'openLink') return false;
  if (typeof url === 'string' && linkAt(url, 0) === url && sameServer(url)) void openUrl(url);
  return true;
}
