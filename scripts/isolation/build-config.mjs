import path from 'node:path';
import fs from 'node:fs';
import ts from 'typescript';
import { preflight, expectedOutputs, within, layout, inspectPath, assertBuildReady } from './infrastructure.mjs';

function selectedInputs(repository) {
  const inputs = ['package.json', 'package-lock.json', 'vite.config.ts',
    'vite.preload.config.ts', 'tsconfig.electron.json', 'index.html'];
  function walk(relative) {
    const directory = inspectPath(path.join(repository, relative));
    if (!fs.existsSync(directory)) return;
    for (const name of fs.readdirSync(directory).sort()) {
      const child = inspectPath(path.join(directory, name));
      const stat = fs.lstatSync(child);
      const file = `${relative}/${name}`;
      if (stat.isDirectory()) walk(file);
      else if (stat.isFile()) inputs.push(file);
      else throw new Error('INPUT_TYPE_UNSUPPORTED');
    }
  }
  for (const directory of ['src', 'public', 'scripts/isolation']) walk(directory);
  return inputs.sort();
}

// Inert configuration factory only: no Vite import, build(), emit(), or spawn.
// Later orchestration must re-preflight, claim a fresh root, then consume once.
export function buildConfigurations(plan, baseline, { initialized = false } = {}) {
  const checked = initialized ? layout(plan) : preflight(plan, baseline);
  const { repository, directories: d } = checked;
  const configPath = path.join(repository, 'tsconfig.electron.json');
  const read = ts.readConfigFile(configPath, ts.sys.readFile);
  if (read.error) throw new Error('TSC_CONFIG_READ');
  if (read.config.extends || read.config.references) throw new Error('TSC_EXTERNAL_CONFIG_UNSUPPORTED');
  const parsed = ts.parseJsonConfigFileContent(read.config, ts.sys, repository, {
    outDir: d.main, rootDir: path.join(repository, 'src'), incremental: false,
    composite: false, tsBuildInfoFile: undefined, declaration: false,
    declarationDir: undefined,
    declarationMap: false, sourceMap: false, inlineSourceMap: false,
    noEmit: false, emitDeclarationOnly: false, noEmitOnError: true,
  }, configPath);
  if (parsed.errors.length || parsed.projectReferences?.length
    || parsed.options.outFile || !parsed.fileNames.length) throw new Error('TSC_CONFIG_UNSUPPORTED');
  const mainOutputs = parsed.fileNames.map((file) => {
    if (!within(path.join(repository, 'src'), file) || !file.endsWith('.ts')
      || file.endsWith('.d.ts')) throw new Error('TSC_INPUT_UNSUPPORTED');
    const target = path.join(d.main, path.relative(path.join(repository, 'src'), file).slice(0, -3) + '.js');
    if (!within(d.main, target)) throw new Error('TSC_OUTPUT_ESCAPE');
    return target;
  }).sort();
  const vite = (config, outDir) => ({
    root: repository, configFile: path.join(repository, config),
    mode: 'production', envDir: checked.root, envFile: false,
    // Avoid Vite's default bundled config loader writing .vite-temp in node_modules.
    configLoader: 'runner', cacheDir: d.buildCache,
    build: { outDir, emptyOutDir: false, sourcemap: false, manifest: false,
      ssrManifest: false, write: true },
  });
  const inputs = selectedInputs(repository);
  if (initialized) assertBuildReady(checked, baseline, inputs);
  return {
    renderer: vite('vite.config.ts', d.renderer),
    preload: vite('vite.preload.config.ts', d.preload),
    main: { fileNames: parsed.fileNames, options: parsed.options },
    inputs,
    expectedOutputs: { ...expectedOutputs(checked), mainFiles: mainOutputs,
      rendererAssetsContract: 'renderer/assets/* (names and hashes require post-build inventory)' },
    restrictions: ['trusted-reviewed-config-and-plugins-only', 'no-build-or-launch-authorization',
      'do-not-reuse-stale-configurations', 'no-cleanup', 'requires-exclusive-local-parent'],
  };
}
