import type { AuditResult } from './types.ts';

/**
 * GeoGebra returns `false` for several commands even when they took effect.
 * Property commands are only treated as successful when their target exists;
 * view commands have no object target and are therefore accepted on a false
 * return value.
 */
const FALSE_SUCCESS_COMMAND = /^\s*(?:Set\w+|Show\w+|ZoomIn|ZoomOut|CenterView|SetViewDirection|SetActiveView)\s*\(/i;
const PROPERTY_TARGET = /^\s*(?:Set\w+|Show\w+)\s*\(\s*([A-Za-z][A-Za-z0-9_]*)/;
const NON_IDEMPOTENT_COMMAND = /^\s*(?:ZoomIn|ZoomOut|SetViewDirection)\s*\(/i;

export function commandAcceptsFalse(line: string, objectNames: readonly string[] | null): boolean {
  if (!FALSE_SUCCESS_COMMAND.test(line)) return false;
  const target = PROPERTY_TARGET.exec(line)?.[1];
  return !target || objectNames === null || objectNames.includes(target);
}

/** Re-running these commands changes the view again, so a retry is never safe. */
export function commandMustNotRetry(line: string): boolean {
  return NON_IDEMPOTENT_COMMAND.test(line);
}

/**
 * Combine command-level execution results with the post-construction audit.
 * A definition can return `true` and still leave no object behind, so the
 * audit is authoritative for missing definitions.
 */
export function reconcileCommandResults(
  commands: readonly string[],
  failedAfterRetry: readonly string[],
  audit: AuditResult,
): { applied: string[]; failedFirstPass: string[] } {
  const failed = new Set([
    ...failedAfterRetry.map((line) => line.trim()),
    ...audit.missing.map((finding) => finding.line.trim()),
  ]);
  const applied: string[] = [];
  const failedFirstPass: string[] = [];
  for (const command of commands) {
    if (failed.has(command.trim())) failedFirstPass.push(command);
    else applied.push(command);
  }
  return { applied, failedFirstPass };
}
