import * as vscode from 'vscode';
import {
  EMPTY_REGISTRY,
  parseRegistry,
  serialiseRegistry,
  type Registry,
} from '../core/repository/registry';

/**
 * Where the registry lives (REQ-GIT-002).
 *
 * Workspace storage, so it is per-workspace and never committed — unlike the reference implementation's
 * project-level VCS mapping file, which lands in the repository it describes.
 */
const FILE = 'repositories.json';

export class RegistryStore {
  constructor(private readonly storageUri: vscode.Uri) {}

  private get uri(): vscode.Uri {
    return vscode.Uri.joinPath(this.storageUri, FILE);
  }

  async read(): Promise<Registry> {
    try {
      const bytes = await vscode.workspace.fs.readFile(this.uri);
      return parseRegistry(new TextDecoder().decode(bytes));
    } catch {
      // Absent or unreadable: start clean rather than failing activation.
      return { ...EMPTY_REGISTRY };
    }
  }

  async write(registry: Registry): Promise<void> {
    await vscode.workspace.fs.createDirectory(this.storageUri);
    await vscode.workspace.fs.writeFile(
      this.uri,
      new TextEncoder().encode(serialiseRegistry(registry)),
    );
  }
}
