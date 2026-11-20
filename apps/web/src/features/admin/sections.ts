import type { ServerDetail } from '@discordia/shared';

import type { AdminSection } from './ServerSettings';
import { GENERAL_SECTIONS } from './sectionsGeneral';
import { PEOPLE_SECTIONS } from './sectionsPeople';

/**
 * Administration sections in display order. The list is the same for every
 * member: hiding a section would only be a hint, because the server authorises
 * each action itself and answers with a clear refusal.
 */
export function sectionsFor(_server: ServerDetail): readonly AdminSection[] {
  const danger = GENERAL_SECTIONS.filter((section) => section.danger);
  const general = GENERAL_SECTIONS.filter((section) => !section.danger);
  return [...general, ...PEOPLE_SECTIONS, ...danger];
}
