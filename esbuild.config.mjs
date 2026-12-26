import * as esbuild from 'esbuild';

const isProduction = process.argv.includes('--production');
const isWatch = process.argv.includes('--watch');
const isTest = process.argv.includes('--test');

if (isTest) {
  await esbuild.build({
    entryPoints: [
      'test/classifier.test.ts',
      'test/profiler.test.ts',
      'test/report.test.ts',
      'test/diskScanner.test.ts',
      'test/storage.test.ts',
      'test/cliHelper.test.ts',
      'test/jsoncHelper.test.ts',
    ],
    bundle: true,
    outdir: 'dist-test',
    format: 'cjs',
    platform: 'node',
    target: 'node18',
    sourcemap: true,
    logLevel: 'warning',
  });
} else {
  /** @type {import('esbuild').BuildOptions} */
  const buildOptions = {
    entryPoints: ['src/extension.ts'],
    bundle: true,
    outfile: 'dist/extension.js',
    external: ['vscode'],
    format: 'cjs',
    platform: 'node',
    target: 'node18',
    minify: isProduction,
    sourcemap: !isProduction,
    logLevel: 'info',
  };

  if (isWatch) {
    const ctx = await esbuild.context(buildOptions);
    await ctx.watch();
    console.log('[ext-diet] Watching for changes...');
  } else {
    await esbuild.build(buildOptions);
  }
}
