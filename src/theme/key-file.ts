import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute } from 'node:path';
import { MAX_KEY_FILE_BYTES, readablePath, withoutBom } from '../core/log/signature-trust';

/** A key file's bytes, or why there are none: `null` is missing, not a regular file, or over 1 MiB. */
export type KeyFile = Buffer | 'not absolute' | 'UTF-16' | null;

/**
 * A signature key file (REQ-LOG-137), read the same way by GongJuBao and by the companion: an
 * absolute path after `~`, never a UNC or device path on Windows (`readablePath`); opened without
 * blocking (`O_NONBLOCK`: a FIFO answers at once); only a regular file, checked on the open file, not
 * the name; at most 1 MiB, bounded by the buffer, so a file that grows after `fstat` is refused, not
 * read whole; a UTF-8 byte order mark removed, and UTF-16 said. No `vscode`: the companion
 * bundles it.
 */
export async function readKeyFile(path: string): Promise<KeyFile> {
  const full = readablePath(path, homedir(), process.platform, isAbsolute);
  if (full === null) return 'not absolute';
  let handle;
  try {
    handle = await open(full, constants.O_RDONLY | (process.platform === 'win32' ? 0 : constants.O_NONBLOCK));
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > MAX_KEY_FILE_BYTES) return null;
    const bytes = Buffer.alloc(MAX_KEY_FILE_BYTES + 1);
    let length = 0;
    for (;;) {
      const { bytesRead } = await handle.read(bytes, length, bytes.length - length, null);
      if (bytesRead === 0 || (length += bytesRead) >= bytes.length) break;
    }
    if (length > MAX_KEY_FILE_BYTES) return null;
    const content = withoutBom(bytes.subarray(0, length));
    return content === 'UTF-16' ? content : Buffer.from(content.buffer, content.byteOffset, content.byteLength);
  } catch {
    return null;
  } finally {
    await handle?.close();
  }
}
