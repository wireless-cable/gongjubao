/**
 * A repository row's colour in a native tree or a tree page (REQ-CMT-103): the icon through a `ThemeColor`, the name
 * through a file decoration on the row's `resourceUri`, both from `repositoryColour`.
 */

import * as vscode from 'vscode';
import { repositoryColour } from '../core/workspace/identity';

/** The scheme of a repository row's `resourceUri`, whose decoration colours its name (REQ-CMT-103); the slot is the path. */
const REPOSITORY_NAME = 'gongjubao-repository';

/**
 * REQ-CMT-103: a repository row's icon and name in the repository's colour. A tree colours a label only through a file
 * decoration, so the row gets a `resourceUri` that `repositoryNames` decorates.
 */
export function colourRepositoryRow(item: vscode.TreeItem, slot: number, icon: string): void {
  item.iconPath = new vscode.ThemeIcon(icon, new vscode.ThemeColor(repositoryColour(slot)));
  item.resourceUri = vscode.Uri.from({ scheme: REPOSITORY_NAME, path: `/${slot}` });
}

/** REQ-CMT-103: the decoration behind `colourRepositoryRow`: the name in the slot's colour, nothing else. */
export const repositoryNames: vscode.FileDecorationProvider = {
  provideFileDecoration(uri: vscode.Uri): vscode.FileDecoration | undefined {
    if (uri.scheme !== REPOSITORY_NAME) return undefined;
    const slot = Number(uri.path.slice(1));
    return Number.isInteger(slot) ? { color: new vscode.ThemeColor(repositoryColour(slot)) } : undefined;
  },
};
