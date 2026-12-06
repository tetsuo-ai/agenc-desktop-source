import { cp, readdir, readlink, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';

export async function validateSnapAppLinks(directory) {
  const root = await realpath(directory);
  async function visit(current) {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isSymbolicLink()) {
        const target = await readlink(path);
        if (isAbsolute(target)) throw Error(`Absolute Snap payload link: ${relative(root, path)}`);
        let resolved;
        try { resolved = await realpath(path); }
        catch { throw Error(`Broken Snap payload link: ${relative(root, path)}`); }
        const destination = relative(root, resolved);
        if (destination === '..' || destination.startsWith('../') || isAbsolute(destination)) {
          throw Error(`External Snap payload link: ${relative(root, path)}`);
        }
      } else if (entry.isDirectory()) {
        await visit(path);
      }
    }
  }
  await visit(root);
}

export async function copySnapApp(source, destination) {
  // Node otherwise rewrites relative links to absolute paths in the build tree.
  await cp(resolve(source), resolve(destination), { recursive: true, verbatimSymlinks: true });
  await validateSnapAppLinks(destination);
}
