import fs from 'node:fs';
import path from 'node:path';
import { listSkillFiles, realpathOrSelf } from '../skills/files';
import type { PortableSkillFile } from './payload';

const SKILL_BUNDLE_FILE_MAX_BYTES = 4 * 1024 * 1024;
const SKILL_BUNDLE_MAX_BYTES = 16 * 1024 * 1024;

/**
 * A library skill folder as a bundle carries it: SKILL.md and the files
 * listSkillFiles lists, base64. Files larger than the bundle carries are
 * left out, so an export and an import's comparison read the same set.
 */
export function collectSkillFiles(dir: string): PortableSkillFile[] {
  const root = realpathOrSelf(dir);
  const files: PortableSkillFile[] = [];
  let total = 0;
  for (const relative of ['SKILL.md', ...listSkillFiles(dir)]) {
    let bytes: Buffer;
    try {
      const full = path.join(root, ...relative.split('/'));
      if (fs.statSync(full).size > SKILL_BUNDLE_FILE_MAX_BYTES) continue;
      bytes = fs.readFileSync(full);
    } catch { continue; }
    if (total + bytes.length > SKILL_BUNDLE_MAX_BYTES) break;
    total += bytes.length;
    files.push({ path: relative, data: bytes.toString('base64') });
  }
  return files;
}
