import rawCatalog from '../../ggb_commands.json';
import generationRules from '../../skills/shared/generation-rules.md?raw';
import ggbBasics from '../../skills/shared/ggb-basics.md?raw';
import {
  CATEGORY_TO_SKILL,
  EXPERT_PROMPT_DESCRIPTION,
  SOP_CARDS_DESCRIPTION,
  assembleDrawingPackFromContent,
  assembleSkillFromContent,
  buildAllowedCommandsSuffix,
  buildCardIndexFromContent,
  buildCatalogFromContent,
  loadSopCardsFromContent,
  type SopContent,
} from '@mathmover/ggb-core/sop-content';
import { createWhitelist, type RawWhitelist } from '@mathmover/ggb-core/whitelist-content';

export type KnowledgeCategory = 'A' | 'B' | 'C' | 'D';

const skillFiles = import.meta.glob('../../skills/*-expert/SKILL.md', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;
const cardFiles = import.meta.glob('../../skills/shared/sops/*.md', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

function parentDirectory(file: string): string {
  return file.split('/').at(-2) ?? '';
}

function cardName(file: string): string {
  return (file.split('/').at(-1) ?? '').replace(/\.md$/, '');
}

const skills = Object.fromEntries(Object.entries(skillFiles).map(([file, text]) => {
  const category = Object.entries(CATEGORY_TO_SKILL).find(([, skill]) => skill === parentDirectory(file))?.[0];
  if (!category) throw new Error(`无法识别移动端专家包: ${file}`);
  return [category, text];
}));
const cards = Object.fromEntries(Object.entries(cardFiles).map(([file, text]) => [cardName(file), text]));

const content: SopContent = { skills, cards, generationRules, ggbBasics };
const whitelist = createWhitelist(rawCatalog as RawWhitelist);
const drawingPack = assembleDrawingPackFromContent(content);
const cardIndex = buildCardIndexFromContent(content);

export const mobileKnowledgeStats = {
  skills: Object.keys(skills).length,
  cards: Object.keys(cards).length,
};

export { EXPERT_PROMPT_DESCRIPTION, SOP_CARDS_DESCRIPTION };

/** Stable base knowledge included in every mobile Agent request. */
export function knowledgeInstructions(): string {
  return [
    drawingPack.text,
    buildAllowedCommandsSuffix(undefined, whitelist.names),
    '## 写法卡目录',
    '',
    '下面是全库目录。题目图片存在时先调用 get_expert_prompt 取得本类完整专家包；普通画图或需要包外补充写法时，用 get_sop_cards 按名字批量取卡。已包含的卡不要重复取，不要凭记忆编指令。',
    '',
    cardIndex.map((card) => `- ${card.name}：${card.title}${card.inputs ? `｜输入：${card.inputs}` : ''}`).join('\n'),
  ].join('\n');
}

export function getExpertPrompt(category: KnowledgeCategory) {
  const { text, metadata } = assembleSkillFromContent(category, content);
  const suffix = buildAllowedCommandsSuffix(category, whitelist.names);
  const catalog = buildCatalogFromContent(category, content);
  return {
    text: text + suffix,
    includedCards:
      `已包含的写法卡（${category} 类，共 ${catalog.length} 张）——正文已嵌入对应流程步骤，无需重复取卡：\n` +
      catalog.map((card) => `- ${card.name}${card.step ? `（流程第 ${card.step} 步）` : ''}：${card.title}${card.inputs ? `｜输入：${card.inputs}` : ''}`).join('\n'),
    metadata: {
      category,
      skill: metadata.skill,
      cards: metadata.cards,
      characters: metadata.characters + suffix.length,
      catalog,
    },
  };
}

export function getSopCards(names: string[]) {
  return loadSopCardsFromContent(names, content);
}
