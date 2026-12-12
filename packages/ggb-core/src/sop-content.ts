/** Browser-safe expert prompt assembly. File loading lives in sop.ts. */

import type { WhitelistNames } from './whitelist-content.ts';

export const CATEGORY_TO_SKILL: Record<string, string> = {
  A: 'function-expert',
  B: 'planar-geometry-expert',
  C: 'conic-expert',
  D: 'solid-geometry-expert',
};

export const CATEGORY_TAXONOMY =
  'A：函数与图像（一次函数、开口向上/向下的二次函数（抛物线）、三角函数、导数、一般函数）\n' +
  'B：平面几何（圆、多边形、角平分线、平面向量）\n' +
  'C：解析几何（椭圆、双曲线、开口向左/向右的抛物线、圆锥曲线）\n' +
  'D：立体几何（正方体、四面体、空间动点、球、旋转体）';

export const EXPERT_PROMPT_DESCRIPTION =
  '**题目增强——只在带了题目图片时取**：把题图变成动图才需要它。' +
  '只有文字（哪怕读起来像题面），或「画一个正方体」「画条抛物线」这类直接指令，**都不要取**——' +
  '取了它会按题图那套画（顶点与真实棱逐条展开、样式齐全），直接画不需要这个代价。' +
  '一次取两样——① 专家 skill（8 步建模流程、每题必用的 GGB 通用写法、严格语法约束）；' +
  '② 本类固定清单中的全部写法卡正文（指令示例、易错点，已嵌入对应流程步骤）。' +
  '一次返回完整专家包，不需要选卡或重复调用 get_sop_cards 取已包含的卡；按题跳过无关分支。' +
  'category 由你根据题目自己判，只决定取哪套建模知识。\n分类标准：\n' + CATEGORY_TAXONOMY;

export const SOP_CARDS_DESCRIPTION =
  '按名字批量取写法卡正文（GGB 指令的具体写法、示例、易错点）。普通画图可从系统简报的目录取卡；' +
  'get_expert_prompt 已包含本类全部固定卡，不要重复取；仅需包内未包含的补充写法时再取。' +
  '不要凭记忆编指令。';

const SOP_REFERENCE = /^[ \t]*\{\{SOP:([a-z0-9-]+)\}\}[ \t]*$/gm;
// (?![\s\S]) is equivalent to an end-of-string anchor without the dotAll flag.
const STEP_BLOCK = /^## ([1-9]\d*)\.[^\n]*\n[\s\S]*?(?=^## [1-9]\d*\.|(?![\s\S]))/gm;

export class SopAssemblyError extends Error {}

/** Raw Markdown sources. Keys are category for skills and card name for cards. */
export interface SopContent {
  skills: Readonly<Record<string, string>>;
  cards: Readonly<Record<string, string>>;
  generationRules: string;
  ggbBasics: string;
}

export interface SkillAssembly {
  text: string;
  metadata: {
    category: string;
    skill: string;
    /** Cards in flow order. */
    cards: string[];
    characters: number;
  };
}

export interface SopCatalogEntry {
  name: string;
  title: string;
  inputs: string;
  step: string;
}

export interface SopIndexEntry {
  name: string;
  title: string;
  inputs: string;
}

/** Normalize universal newlines and trailing whitespace so output never depends on checkout style. */
export function normalizeSopText(text: string): string {
  return text.replace(/\r\n?/g, '\n').replace(/\s+$/, '');
}

function stripFrontmatter(text: string): string {
  if (text.startsWith('---')) {
    const end = text.indexOf('\n---', 3);
    if (end !== -1) return text.slice(end + 4).replace(/^\n+/, '');
  }
  return text;
}

function skillText(content: SopContent, category: string): string {
  const skill = CATEGORY_TO_SKILL[category];
  if (!skill) throw new SopAssemblyError(`未知专家类别: ${JSON.stringify(category)}`);
  const text = content.skills[category];
  if (typeof text !== 'string') throw new SopAssemblyError(`专家 SKILL 缺失: ${skill}`);
  return normalizeSopText(text);
}

function cardText(content: SopContent, name: string, category?: string): string {
  if (typeof name !== 'string' || !/^[a-z0-9-]+$/.test(name)) {
    throw new SopAssemblyError(`非法 SOP 名称: ${JSON.stringify(name)}`);
  }
  const text = content.cards[name];
  if (typeof text !== 'string') {
    const where = category ? `（${CATEGORY_TO_SKILL[category] ?? category}）` : '';
    throw new SopAssemblyError(`SOP 卡缺失: ${name}${where}`);
  }
  return normalizeSopText(text);
}

function sopNames(body: string, category: string): string[] {
  const names = [...body.matchAll(new RegExp(SOP_REFERENCE.source, 'gm'))].map((match) => match[1]);
  const skill = CATEGORY_TO_SKILL[category];
  if (names.length === 0 || body.replace(new RegExp(SOP_REFERENCE.source, 'gm'), '').includes('{{SOP')) {
    throw new SopAssemblyError(`${skill}: SOP 插入位置缺失或格式错误；应独占一行写 {{SOP:card-name}}`);
  }
  if (new Set(names).size !== names.length) {
    throw new SopAssemblyError(`${skill}: SOP 插入位置重复`);
  }
  const blocks = [...body.matchAll(new RegExp(STEP_BLOCK.source, 'gm'))].map((match) => match[0]);
  const steps = [...body.matchAll(new RegExp(STEP_BLOCK.source, 'gm'))].map((match) => match[1]);
  if (new Set(steps).size !== steps.length) {
    throw new SopAssemblyError(`${skill}: 编号步骤重复`);
  }
  const inBlocks = new Set(blocks.join('').matchAll(new RegExp(SOP_REFERENCE.source, 'gm')));
  const inBlockNames = new Set([...inBlocks].map((match) => match[1]));
  if (inBlockNames.size !== names.length || !names.every((name) => inBlockNames.has(name))) {
    throw new SopAssemblyError(`${skill}: SOP 插入位置必须位于编号步骤`);
  }
  return names;
}

function readCardMeta(content: SopContent, name: string): { title: string; inputs: string } {
  const body = cardText(content, name);
  const head = /^#\s*SOP:\s*[a-z0-9-]+\s*—\s*(.+)$/m.exec(body);
  const inputs = /^输入：(.*)$/m.exec(body);
  return {
    title: (head?.[1] ?? '').trim(),
    inputs: (inputs?.[1] ?? '').trim(),
  };
}

function inlineSopCards(skillBody: string, category: string, content: SopContent): string {
  return skillBody.replace(
    new RegExp(SOP_REFERENCE.source, 'gm'),
    (_match, name: string) => {
      const card = cardText(content, name, category);
      if (card.includes('{{SOP')) {
        throw new SopAssemblyError(`${CATEGORY_TO_SKILL[category]}/${name}: SOP 卡片不得嵌套引用`);
      }
      return card.replace(/^# /, '### ') + '\n';
    },
  );
}

export function assembleSkillFromContent(category: string, content: SopContent): SkillAssembly {
  const skillRaw = stripFrontmatter(skillText(content, category));
  const names = sopNames(skillRaw, category);
  const body = inlineSopCards(skillRaw, category, content);
  const text = [
    normalizeSopText(content.generationRules),
    normalizeSopText(content.ggbBasics),
    body,
  ].join('\n\n').trim();
  return {
    text,
    metadata: {
      category,
      skill: CATEGORY_TO_SKILL[category],
      cards: names,
      characters: text.length,
    },
  };
}

export function buildCardIndexFromContent(content: SopContent): SopIndexEntry[] {
  return Object.keys(content.cards).sort().map((name) => ({ name, ...readCardMeta(content, name) }));
}

export function assembleDrawingPackFromContent(content: SopContent): { text: string; characters: number } {
  const text = [
    normalizeSopText(content.generationRules),
    normalizeSopText(content.ggbBasics),
  ].join('\n\n').trim();
  return { text, characters: text.length };
}

export function buildCatalogFromContent(category: string, content: SopContent): SopCatalogEntry[] {
  const skillRaw = stripFrontmatter(skillText(content, category));
  const names = sopNames(skillRaw, category);
  const stepOf = new Map<string, string>();
  for (const block of skillRaw.matchAll(new RegExp(STEP_BLOCK.source, 'gm'))) {
    for (const reference of block[0].matchAll(new RegExp(SOP_REFERENCE.source, 'gm'))) {
      if (!stepOf.has(reference[1])) stepOf.set(reference[1], block[1]);
    }
  }
  return names.map((name) => ({ name, step: stepOf.get(name) ?? '', ...readCardMeta(content, name) }));
}

export function loadSopCardsFromContent(
  names: string[],
  content: SopContent,
): { cards: { name: string; text: string }[]; unknown: string[]; suggestions: string[] } {
  const all = Object.keys(content.cards).sort();
  const cards: { name: string; text: string }[] = [];
  const unknown: string[] = [];
  const seen = new Set<string>();
  for (const raw of names) {
    const name = String(raw ?? '').trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    if (!/^[a-z0-9-]+$/.test(name) || !all.includes(name)) {
      unknown.push(name);
      continue;
    }
    cards.push({ name, text: cardText(content, name) });
  }
  const suggestions = unknown
    .map((name) => all.filter((candidate) => candidate.includes(name) || name.includes(candidate)).slice(0, 3))
    .flat()
    .filter((name, index, values) => values.indexOf(name) === index)
    .slice(0, 5);
  return { cards, unknown, suggestions };
}

/** Command constraints generated from the same whitelist used by validation. */
export function buildAllowedCommandsSuffix(category: string | undefined, names: WhitelistNames): string {
  const views: Array<'2d' | '3d'> = category && category !== 'D' ? ['2d'] : ['2d', '3d'];
  const constructorLines: string[] = [];
  for (const view of views) {
    const commands = names[view];
    if (commands.length) {
      constructorLines.push(`- ${view === '3d' ? '3D ' : ''}构造命令: ${commands.join(', ')}`);
    }
  }
  return (
    '\n### 严格语法约束（系统自动生成，与校验白名单同源）\n' +
    constructorLines.join('\n') +
    `\n- 属性命令: ${names.attributes.join(', ')}` +
    `\n- 视图命令: ${names.globals.join(', ')}` +
    '\n- 仅可使用以上命令，不要使用任何其他命令，不要输出注释或说明文字。' +
    '\n- 上述为输入栏命令，不是 JavaScript API。坐轴/网格用 ShowAxes/ShowGrid；' +
    '标签模式用 SetLabelMode，平行平面用 Plane(点,平面)。' +
    '命令重载按对象类型选择，不能把函数当圆锥曲线或把点当数值。\n'
  );
}
