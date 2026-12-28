import { artifactTypeForPath } from 'michi-shared';
import { artifactTypeLabel } from '../../artifacts/artifactListModel';

/** What a page a Bot made is, in the word the Artifacts list has for it: "HTML", "Doc", "CSV". */
export const madeKind = (file: string | null): string => (file ? artifactTypeLabel({ filePath: file }, artifactTypeForPath(file)) : 'Page');
