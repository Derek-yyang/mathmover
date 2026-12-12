import { expect, it } from 'vitest';
import { constructionInstructions, inspectConstruction } from '../src/construction';

it('accepts a valid construction without command or semantic findings', () => {
  const validation = inspectConstruction([
    'MODE: 2D',
    'A = (0, 0)',
    'B = (2, 0)',
    'c = Circle(A, B)',
    'SetColor(c, "#ff0000")',
  ]);
  expect(validation.ok).toBe(true);
  expect(validation.commandProblems).toEqual([]);
  expect(validation.semantic.failures).toEqual([]);
});

it('reports unknown commands and invalid signatures from the shared catalog', () => {
  const validation = inspectConstruction(['A = (0, 0)', 'Tangnet(A, 1)', 'c = Circle(A)']);
  expect(validation.ok).toBe(false);
  expect(validation.unknownLines).toEqual(['Tangnet(A, 1)']);
  expect(validation.commandProblems.map(problem => problem.line)).toEqual(['Tangnet(A, 1)', 'c = Circle(A)']);
});

it('reports free parameters and orphan sliders from the shared semantic check', () => {
  const validation = inspectConstruction(['P = (t, t^2)', 's = Slider(0, 1, 0.1)']);
  expect(validation.semantic.failures.map(failure => failure.check)).toEqual(['free_param', 'orphan_slider']);
});

it('uses the shared construction workflow guidance in both modes', () => {
  expect(constructionInstructions('build')).toContain('按完整阶段应用');
  expect(constructionInstructions('modify')).toContain('incremental=true');
  expect(constructionInstructions('build')).toContain('incremental=false');
});
