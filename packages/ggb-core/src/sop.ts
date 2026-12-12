/**
 * Node file adapter for expert prompt assembly.
 * Browser hosts import the pure functions from `sop-content.ts` and provide bundled Markdown.
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  assembleDrawingPackFromContent,
  assembleSkillFromContent,
  buildCardIndexFromContent,
  buildCatalogFromContent,
  loadSopCardsFromContent,
  CATEGORY_TO_SKILL,
  type SopContent,
} from './sop-content.ts';

export {
  CATEGORY_TO_SKILL,
  CATEGORY_TAXONOMY,
  EXPERT_PROMPT_DESCRIPTION,
  SOP_CARDS_DESCRIPTION,
  SopAssemblyError,
  buildAllowedCommandsSuffix,
  normalizeSopText,
} from './sop-content.ts';
export type {
  SkillAssembly,
  SopCatalogEntry,
  SopContent,
  SopIndexEntry,
} from './sop-content.ts';

function read(file: string): string {
  return fs.readFileSync(file, 'utf-8');
}

function loadContent(rootDir: string): SopContent {
  const skills = Object.fromEntries(
    Object.entries(CATEGORY_TO_SKILL).map(([category, skill]) => [
      category,
      read(path.join(rootDir, 'skills', skill, 'SKILL.md')),
    ]),
  );
  const cards = Object.fromEntries(
    fs.readdirSync(path.join(rootDir, 'skills', 'shared', 'sops'))
      .filter((file) => file.endsWith('.md'))
      .sort()
      .map((file) => [file.replace(/\.md$/, ''), read(path.join(rootDir, 'skills', 'shared', 'sops', file))]),
  );
  return {
    skills,
    cards,
    generationRules: read(path.join(rootDir, 'skills', 'shared', 'generation-rules.md')),
    ggbBasics: read(path.join(rootDir, 'skills', 'shared', 'ggb-basics.md')),
  };
}

export function assembleSkill(category: string, rootDir: string) {
  return assembleSkillFromContent(category, loadContent(rootDir));
}

export function buildCardIndex(rootDir: string) {
  return buildCardIndexFromContent(loadContent(rootDir));
}

export function assembleDrawingPack(rootDir: string) {
  return assembleDrawingPackFromContent(loadContent(rootDir));
}

export function buildCatalog(category: string, rootDir: string) {
  return buildCatalogFromContent(category, loadContent(rootDir));
}

export function loadSopCards(names: string[], rootDir: string) {
  return loadSopCardsFromContent(names, loadContent(rootDir));
}
