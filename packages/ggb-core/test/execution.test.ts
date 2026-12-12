import { describe, expect, it } from 'vitest';
import { commandAcceptsFalse, commandMustNotRetry, reconcileCommandResults } from '../src/execution.ts';
import type { AuditResult } from '../src/types.ts';

const cleanAudit: AuditResult = { findings: [], missing: [], undefinedObjs: [], degraded: false };

describe('commandAcceptsFalse', () => {
  it('accepts false only for existing property targets and view commands', () => {
    expect(commandAcceptsFalse('SetColor(f, "#f00")', ['f'])).toBe(true);
    expect(commandAcceptsFalse('SetColor(f, "#f00")', ['g'])).toBe(false);
    expect(commandAcceptsFalse('ShowAxes(1, true)', [])).toBe(true);
    expect(commandAcceptsFalse('ZoomIn(2)', [])).toBe(true);
    expect(commandAcceptsFalse('SetViewDirection((1,1,1))', [])).toBe(true);
    expect(commandAcceptsFalse('A = (0, 0)', ['A'])).toBe(false);
  });

  it('keeps the false-success rule when object probing is unavailable', () => {
    expect(commandAcceptsFalse('SetColor(f, "#f00")', null)).toBe(true);
  });

  it('marks relative view commands as unsafe to retry', () => {
    expect(commandMustNotRetry('ZoomIn(2)')).toBe(true);
    expect(commandMustNotRetry('ZoomOut(2)')).toBe(true);
    expect(commandMustNotRetry('SetViewDirection((1,1,1))')).toBe(true);
    expect(commandMustNotRetry('CenterView((0,0))')).toBe(false);
  });
});

describe('reconcileCommandResults', () => {
  it('reports retry failures and audit-missing definitions as failed', () => {
    const audit: AuditResult = {
      findings: [{ kind: 'missing', name: 'B', line: 'B = Line(A, C)' }],
      missing: [{ kind: 'missing', name: 'B', line: 'B = Line(A, C)' }],
      undefinedObjs: [],
      degraded: false,
    };
    expect(reconcileCommandResults(
      ['A = (0, 0)', 'B = Line(A, C)', 'Tangnet(A, 1)'],
      ['Tangnet(A, 1)'],
      audit,
    )).toEqual({
      applied: ['A = (0, 0)'],
      failedFirstPass: ['B = Line(A, C)', 'Tangnet(A, 1)'],
    });
  });

  it('keeps undefined values in the audit without calling their commands failed', () => {
    const audit: AuditResult = {
      findings: [{ kind: 'undefined', name: 'E', line: 'E = (Root(f, 2, 4), 0)' }],
      missing: [],
      undefinedObjs: [{ kind: 'undefined', name: 'E', line: 'E = (Root(f, 2, 4), 0)' }],
      degraded: false,
    };
    expect(reconcileCommandResults(['E = (Root(f, 2, 4), 0)'], [], audit)).toEqual({
      applied: ['E = (Root(f, 2, 4), 0)'],
      failedFirstPass: [],
    });
  });

  it('returns every command as applied for a clean audit', () => {
    expect(reconcileCommandResults(['A = (0, 0)'], [], cleanAudit)).toEqual({
      applied: ['A = (0, 0)'],
      failedFirstPass: [],
    });
  });
});
