import { expect, it } from 'vitest';
import {
  getExpertPrompt,
  getSopCards,
  knowledgeInstructions,
  mobileKnowledgeStats,
} from '../src/knowledge';

const categories = ['A', 'B', 'C', 'D'] as const;

it('bundles all four expert skills and all eighteen SOP cards', () => {
  expect(mobileKnowledgeStats).toEqual({ skills: 4, cards: 18 });
  const referenced = new Set(categories.flatMap(category => getExpertPrompt(category).metadata.cards));
  expect(referenced.size).toBe(18);
  expect(getSopCards([...referenced]).cards).toHaveLength(18);
});

it.each([
  ['A', 11],
  ['B', 9],
  ['C', 12],
  ['D', 13],
] as const)('assembles the complete %s expert package with %i inlined cards', (category, count) => {
  const prompt = getExpertPrompt(category);
  expect(prompt.metadata.cards).toHaveLength(count);
  expect(prompt.metadata.catalog).toHaveLength(count);
  expect(prompt.text).toContain('共同输出约定');
  expect(prompt.text).toContain('通用 GGB 写法');
  expect(prompt.text).toContain('## 1. 清点对象');
  expect(prompt.text).toContain('### 严格语法约束');
  expect(prompt.text).not.toContain('{{SOP');
  expect(prompt.includedCards).toContain(`共 ${count} 张`);
});

it('limits 2D expert packages to 2D commands and keeps 3D commands for solid geometry', () => {
  expect(getExpertPrompt('A').text).not.toContain('3D 构造命令');
  expect(getExpertPrompt('D').text).toContain('3D 构造命令');
});

it('exposes every card through the base index and reports unknown names', () => {
  const instructions = knowledgeInstructions();
  const allNames = categories.flatMap(category => getExpertPrompt(category).metadata.cards);
  for (const name of new Set(allNames)) expect(instructions).toContain(`- ${name}：`);

  const result = getSopCards(['intersection', 'intersect', 'nosuch']);
  expect(result.cards.map(card => card.name)).toEqual(['intersection']);
  expect(result.unknown).toEqual(['intersect', 'nosuch']);
  expect(result.suggestions).toContain('intersection');
});
