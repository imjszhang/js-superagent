// Optional per-project JS Mesh policy. The policy selects a fixed local path, never an arbitrary command.
import { createHash } from 'node:crypto';
import { accessSync, constants, lstatSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, delimiter, join } from 'node:path';

export function meshServiceNode(root, explicit, searchPath) {
  const project = createHash('sha256').update(realpathSync(root)).digest('hex');
  const base = join(homedir(), '.local/share/js-mesh');
  const file = join(base, 'project-agent/pins', project + '.json');
  let entry;
  try { entry = lstatSync(file); }
  catch (err) { if (err.code === 'ENOENT') return null; throw err; }
  if (!entry.isFile() || entry.size > 2048 || entry.nlink !== 1 || entry.mode & 0o077 ||
      entry.uid !== process.getuid() || realpathSync(file) !== file) throw Error('Unsafe JS Mesh runtime policy');
  const pin = JSON.parse(readFileSync(file, 'utf8'));
  const node = join(base, 'node-runtime/current/bin/node');
  if (pin.schemaVersion !== 1 || pin.project !== project || pin.node !== 'mesh' ||
      realpathSync(node) !== node || !statSync(node).isFile() ||
      (explicit !== undefined && explicit !== node) ||
      (searchPath !== undefined && searchPath.split(delimiter)[0] !== dirname(node))) {
    throw Error('JS Mesh Node policy mismatch. Use the project service wrapper or repair the stopped deployment');
  }
  accessSync(node, constants.X_OK);
  return node;
}
