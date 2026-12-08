import type * as vscode from 'vscode';
import { scriptPayload } from '../core/log/csp';

/**
 * REQ-DIF-102: the find widget's history, find and replace kept apart, kept per workspace
 * like VS Code's `editor.find.history` default, and shared by every diff and merge tab. The pages read it from the
 * element this writes and send it back as `findHistory`.
 */
const KEY = 'gongjubao.findHistory';
export const FIND_HISTORY_ID = 'find-history';
let memento: vscode.Memento | undefined;

/** At activation: the workspace's storage. */
export function keepFindHistoryIn(storage: vscode.Memento): void {
  memento = storage;
}

interface FindHistory { find: string[]; replace: string[] }

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((each): each is string => typeof each === 'string' && each.length <= 1000).slice(-50) : [];
}

export function findHistory(): FindHistory {
  const kept = memento?.get<unknown>(KEY) as Partial<Record<keyof FindHistory, unknown>> | undefined;
  return { find: strings(kept?.find), replace: strings(kept?.replace) };
}

export function findHistoryElement(): string {
  return `<script type="application/json" id="${FIND_HISTORY_ID}">${scriptPayload(findHistory())}</script>`;
}

/** A page's `{ kind|type: 'findHistory', history }`: kept, every entry checked (REQ-ARC-031). True when it was one. */
export function receiveFindHistory(raw: unknown): boolean {
  if (typeof raw !== 'object' || raw === null) return false;
  const message = raw as { kind?: unknown; type?: unknown; history?: unknown };
  if (message.kind !== 'findHistory' && message.type !== 'findHistory') return false;
  const history = message.history as Partial<Record<keyof FindHistory, unknown>> | undefined;
  void memento?.update(KEY, { find: strings(history?.find), replace: strings(history?.replace) });
  return true;
}
