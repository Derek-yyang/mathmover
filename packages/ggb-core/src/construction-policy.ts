/** Host-neutral construction workflow shared by desktop, online and mobile agents. */

export const CONSTRUCTION_APPLY_GUIDANCE = [
  '按完整阶段应用：创建对象时一并写好必要样式，沿用默认值时不补写样式命令。',
  '简单图形可一次提交完整构造；复杂图形按基础图形、动点与关联对象等完整阶段更新，让用户看见进展，不按单个对象或样式属性拆批。',
  '检查回执后，将已发现的问题集中修改再 apply；无效行、对象缺失、依赖、点名对应或运动边界错误必须修复，不硬性限制修正次数。',
  '构造完整、依赖正确、运动符合题意、画面可读且自检通过后，直接输出结果，不为轻微外观差异再开一轮美化；用户明确要求的外观修改或影响可读性的视图问题仍应处理。',
].join('');

export const CONSTRUCTION_FEEDBACK_GUIDANCE =
  'apply 回执里的失败行、命令校验问题和体检发现都必须处理；修正后再次 apply，直到构造完整且自检通过。';
