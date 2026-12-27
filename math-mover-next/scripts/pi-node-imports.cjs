// Pi AI 1.12 probes three Node builtins with a computed import() during Anthropic
// initialization. Turbopack and webpack otherwise emit throwing context modules.
// Keep the probes lazy, but expose their targets to the bundler. No vendor edits.
module.exports = function piNodeImports(source) {
  for (const builtin of ['fs', 'os', 'path']) {
    const call = `dynamicImport(NODE_${builtin.toUpperCase()}_SPECIFIER)`;
    if (!source.includes(call)) throw new Error('Recheck Pi AI Node imports after upgrading the SDK.');
    source = source.replace(call, `import('node:${builtin}')`);
  }
  return source.replace(/^const dynamicImport = .*;$/m, '');
};
