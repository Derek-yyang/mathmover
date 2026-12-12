import rawCatalog from '../../ggb_commands.json';
import { createCatalog, inspectLedger, type RawCatalog } from '@mathmover/ggb-core/catalog';
import { semanticCheck, type SemanticResult } from '@mathmover/ggb-core/semantic';
import {
  CONSTRUCTION_APPLY_GUIDANCE,
  CONSTRUCTION_FEEDBACK_GUIDANCE,
} from '@mathmover/ggb-core/construction-policy';
import { knowledgeInstructions } from './knowledge';

export type ConstructionMode = 'build' | 'modify';

export interface ConstructionValidation {
  ok: boolean;
  commandProblems: ReturnType<typeof inspectLedger>['problems'];
  unknownLines: string[];
  semantic: SemanticResult;
}

const catalog = createCatalog(rawCatalog as RawCatalog);
const knownCommands = new Set([
  ...catalog.canonical.keys(),
  ...catalog.aliases.keys(),
  ...catalog.aliases.values(),
  ...catalog.expressionFunctions,
]);

/** Report the same command and semantic problems as the desktop apply tool without blocking execution. */
export function inspectConstruction(commands: readonly string[]): ConstructionValidation {
  const lines = commands.flatMap(command => String(command).split('\n'));
  const ledger = inspectLedger(lines, catalog);
  const semantic = semanticCheck(lines.join('\n'), { knownCommandLower: knownCommands });
  return {
    ok: ledger.problems.length === 0 && semantic.ok,
    commandProblems: ledger.problems,
    unknownLines: ledger.unknownLines,
    semantic,
  };
}

export function constructionInstructions(mode: ConstructionMode): string {
  const lines = [
    '你是 MathMover 的 GeoGebra 构造助手，面向中学数学。',
    '收到题目或题图后，先调用 ggb_get_state 读取当前画布。',
    '然后调用 ggb_apply 把 GeoGebra 指令下发到画布。',
    '必须调用工具，不要只在回复里描述构造步骤。',
    '题目图片存在时，先判断 A/B/C/D 类别并调用 get_expert_prompt；纯文字或直接画图不取专家包。',
    '需要具体写法时调用 get_sop_cards，不要凭记忆编指令。',
    CONSTRUCTION_FEEDBACK_GUIDANCE,
    CONSTRUCTION_APPLY_GUIDANCE,
    '最终回复用中文简洁说明做了什么；上面的严格语法约束只约束 ggb_apply 的 commands，不要把指令清单当最终回复。',
    knowledgeInstructions(),
  ];
  if (mode === 'modify') {
    lines.push('这是修改现有图形的请求：保留已有对象，只把新增或需要重定义的指令用 incremental=true 下发。');
  } else {
    lines.push('这是新建图形的请求：用 incremental=false 下发完整指令清单。');
  }
  return lines.join('\n');
}
