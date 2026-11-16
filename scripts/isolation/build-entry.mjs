import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  absolute, canonical, inspectPath, layout, preflight, makeManifest,
  createDirectories, finalizeRun, verifyManifest, assertBuildReady, within, verifyInputSnapshot,
} from './infrastructure.mjs';
import { contextFor, failRun, transitionRun, verifyRunManifest } from './run-lifecycle.mjs';
import { buildEvidence, toolchainEvidence, environmentEvidence,
  resolvedViteEvidence } from './build-evidence.mjs';

const repository = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const samePath = (a, b) => typeof a === 'string' && typeof b === 'string'
  && absolute(a) === absolute(b);

export function validateOptions(options) {
  const keys = ['schema', 'mode', 'root', 'runId', 'exclusiveParent', 'baseline'];
  if (!options || Object.keys(options).some((key) => !keys.includes(key))
    || options.schema !== 'aas-isolated-build/1' || options.mode !== 'production'
    || (options.exclusiveParent !== undefined && typeof options.exclusiveParent !== 'boolean')
    || !/^[a-zA-Z0-9-]{1,80}$/u.test(options.runId ?? '')
    || !options.baseline?.protected?.some((item) => item.path === 'PAGE_SECURITY.diff'
      && /^[a-f0-9]{64}$/u.test(item.sha256))) throw new Error('INVALID_BUILD_RUN_CONFIGURATION');
  return { ...options, root: absolute(options.root) };
}

export function readIsolationOptions(argv = process.argv.slice(2)) {
  if (argv.length !== 1 || !argv[0].startsWith('--config='))
    throw new Error('EXPLICIT_RUN_CONFIG_REQUIRED');
  const file = inspectPath(absolute(argv[0].slice('--config='.length)));
  const stat = fs.statSync(file);
  if (!stat.isFile() || stat.size > 4 * 1024 * 1024) throw new Error('RUN_CONFIG_SIZE_OR_TYPE');
  return validateOptions(JSON.parse(fs.readFileSync(file, 'utf8')));
}

export function configurationBinding(configurations) {
  // Drop optional undefined compiler fields, not executable configuration hooks.
  const binding = {
    schema: 'aas-build-configuration/1',
    main: JSON.parse(JSON.stringify(configurations.main)),
    renderer: configurations.renderer,
    preload: configurations.preload,
    expectedOutputs: configurations.expectedOutputs,
  };
  canonical(binding);
  return binding;
}

export async function prepareIsolationBuild(options, {
  planLayout = layout, workspacePreflight = preflight,
  configure = async (...args) => (await import('./build-config.mjs')).buildConfigurations(...args),
  createManifest = makeManifest,
  claim = createDirectories, finalize = finalizeRun, admit = assertBuildReady,
  resolveSessions = createBuildSessions,
  tools = toolchainEvidence, environment = environmentEvidence,
  bind = buildEvidence,
} = {}) {
  options = validateOptions(options);
  const plan = planLayout({ repository, root: options.root });
  workspacePreflight(plan, options.baseline);
  const configurations = await configure(plan, options.baseline);
  assertConfigurationPaths(configurations, plan);
  const manifestOptions = { inputs: configurations.inputs, runId: options.runId };
  // Read input hashes before claiming; no resolved config or compiler execution yet.
  createManifest(plan, manifestOptions);
  const claimed = claim(plan, options.baseline, { runId: options.runId });
  try {
    const sessions = await resolveSessions(configurations, claimed);
    const toolchain = tools(repository);
    const env = environment();
    const resolvedVite = {
      renderer: resolvedViteEvidence(sessions.renderer.config),
      preload: resolvedViteEvidence(sessions.preload.config),
    };
    const binding = bind(configurations, sessions, toolchain, env, { resolvedVite });
    const run = finalize(claimed, options.baseline, { ...manifestOptions, buildConfiguration: binding });
    admit(run.layout, options.baseline, configurations.inputs, binding);
    return { ...run, configurations, binding, sessions, toolchain, environment: env,
      resolvedVite, baseline: options.baseline };
  } catch {
    let reason = 'OWNERSHIP_UNAVAILABLE_SCENE_RETAINED';
    try { reason = failRun(contextFor(claimed, options.runId)); } catch { /* Do not write to unowned paths. */ }
    throw new Error(`BUILD_PREPARATION_FAILED_${reason}`);
  }
}

export function verifyPrepared(prepared) {
  const { configurations, binding } = prepared;
  assertConfigurationPaths(configurations, prepared.layout);
  if (canonical(buildEvidence(configurations, prepared.sessions, prepared.toolchain, prepared.environment,
    { resolvedVite: prepared.resolvedVite }))
    !== canonical(binding))
    throw new Error('BUILD_CONFIGURATION_CHANGED');
  verifyManifest(prepared.manifest, prepared.layout, configurations.inputs, binding);
  assertBuildReady(prepared.layout, prepared.baseline, configurations.inputs, binding);
}

export function verifyBoundInputs(prepared) {
  verifyInputSnapshot(prepared.layout, prepared.baseline, prepared.manifest, prepared.binding);
  if (canonical(toolchainEvidence(repository)) !== canonical(prepared.toolchain)
    || canonical(environmentEvidence()) !== canonical(prepared.environment)
    || canonical(buildEvidence(prepared.configurations, prepared.sessions, prepared.toolchain,
      prepared.environment, { resolvedVite: prepared.resolvedVite }))
      !== canonical(prepared.binding)) throw new Error('BUILD_EVIDENCE_CHANGED');
}

function outputGuard(inline, plan) {
  return {
    name: 'aas-isolation-output-guard', enforce: 'post',
    configResolved: { order: 'post', handler(config) { assertViteResolved(config, inline, plan); } },
    outputOptions: { order: 'post', handler(output) {
      if (output.file || (output.dir && !samePath(output.dir, inline.build.outDir)))
        throw new Error('VITE_OUTPUT_OVERRIDE');
    } },
    generateBundle: { order: 'post', handler(_options, bundle) {
      contextFor(plan);
      for (const asset of Object.values(bundle)) {
        const name = asset.fileName;
        if (typeof name !== 'string' || path.isAbsolute(name) || name.split(/[\\/]/u).includes('..'))
          throw new Error('VITE_UNEXPECTED_OUTPUT');
        const file = inspectPath(path.resolve(inline.build.outDir, name));
        if (!within(inline.build.outDir, file) || fs.existsSync(file))
          throw new Error('VITE_UNEXPECTED_OUTPUT');
      }
    } },
  };
}

export async function createBuildSessions(configurations, plan) {
  environmentEvidence();
  const vite = await import('vite');
  const result = {};
  for (const role of ['renderer', 'preload']) {
    const inline = configurations[role];
    // Legacy single-environment builder resolves once; build reuses that instance.
    const builder = await vite.createBuilder({ ...inline, plugins: [outputGuard(inline, plan)] }, true);
    if (Object.keys(builder.environments).join(',') !== 'client') throw new Error('VITE_ENVIRONMENT_UNSUPPORTED');
    const environment = builder.environments.client;
    assertViteResolved(environment.config, inline, plan);
    result[role] = { config: environment.config, version: vite.version,
      build: () => builder.build(environment) };
  }
  return result;
}

export function assertConfigurationPaths(configurations, plan) {
  const d = plan.directories;
  if (!samePath(configurations.main.options.outDir, d.main)
    || !samePath(configurations.main.options.rootDir, path.join(plan.repository, 'src'))
    || configurations.main.options.incremental !== false
    || configurations.main.options.composite !== false
    || configurations.main.options.outFile || configurations.main.options.declarationDir
    || configurations.main.options.tsBuildInfoFile)
    throw new Error('TYPESCRIPT_CONFIGURATION_ESCAPE');
  for (const [role, inline] of [['renderer', configurations.renderer], ['preload', configurations.preload]]) {
    if (!samePath(inline.build.outDir, d[role]) || inline.configLoader !== 'runner'
      || !samePath(inline.configFile, path.join(plan.repository, role === 'renderer'
        ? 'vite.config.ts' : 'vite.preload.config.ts')))
      throw new Error('VITE_INLINE_CONFIGURATION_ESCAPE');
    assertViteResolved(inline, inline, plan);
  }
}

export function assertViteResolved(config, inline, plan) {
  if (!samePath(config.root, plan.repository) || !samePath(config.build.outDir, inline.build.outDir)
    || !samePath(config.cacheDir, plan.directories.buildCache)
    || (config.envDir !== false && !samePath(config.envDir, plan.root))
    || config.build.emptyOutDir !== false || config.build.write !== true
    || config.mode !== 'production' || config.build.watch
    || config.build.sourcemap || config.build.manifest || config.build.ssrManifest)
    throw new Error('VITE_RESOLVED_CONFIGURATION_ESCAPE');
  for (const options of [config.build.rolldownOptions, config.build.rollupOptions]) {
    for (const output of Array.isArray(options?.output) ? options.output : [options?.output]) {
      if (!output) continue;
      if (output.file || (output.dir && !samePath(output.dir, inline.build.outDir)))
        throw new Error('VITE_OUTPUT_OVERRIDE');
      for (const key of ['entryFileNames', 'chunkFileNames', 'assetFileNames']) {
        const name = output[key];
        if (name !== undefined && (typeof name !== 'string' || path.isAbsolute(name)
          || name.split(/[\\/]/u).includes('..'))) throw new Error('VITE_OUTPUT_NAME_UNSUPPORTED');
      }
    }
  }
}

export async function executeIsolationBuild(prepared, {
  loadTools = async () => import('typescript'),
  verify = verifyPrepared,
  recheck = verifyBoundInputs,
  lifecycle = transitionRun,
  ownership = contextFor,
} = {}) {
  verify(prepared);
  const { default: ts } = await loadTools();
  const { configurations, layout: plan } = prepared;
  const context = ownership(plan, prepared.manifest.payload.runId);
  const check = () => recheck(prepared);
  try {
    if (ts.version !== prepared.toolchain.packages.typescript.version
      || ['renderer', 'preload'].some((role) =>
        prepared.sessions[role].version !== prepared.toolchain.packages.vite.version))
      throw new Error('LOADED_TOOLCHAIN_VERSION_MISMATCH');
    lifecycle(context, 'building', prepared.manifest.integrity.digest, () => {
      verify(prepared); check();
    });
    const host = ts.createCompilerHost(configurations.main.options);
    const writeFile = host.writeFile.bind(host);
    host.writeFile = (file, ...args) => {
      ownership(plan, prepared.manifest.payload.runId);
      inspectPath(file);
      if (!within(plan.directories.main, file)
        || !configurations.expectedOutputs.mainFiles.includes(path.normalize(file))
        || fs.existsSync(file)) throw new Error('TYPESCRIPT_UNEXPECTED_OUTPUT');
      writeFile(file, ...args);
    };
    const program = ts.createProgram(configurations.main.fileNames, configurations.main.options, host);
    if (ts.getPreEmitDiagnostics(program).some((d) => d.category === ts.DiagnosticCategory.Error))
      throw new Error('ISOLATED_TYPESCRIPT_DIAGNOSTICS');
    const result = program.emit();
    if (result.emitSkipped || result.diagnostics.some((d) => d.category === ts.DiagnosticCategory.Error))
      throw new Error('ISOLATED_TYPESCRIPT_EMIT_FAILED');
    for (const role of ['renderer', 'preload']) {
      assertViteResolved(prepared.sessions[role].config, configurations[role], plan);
      verifyRunManifest(plan, prepared.manifest, ['building']);
      check();
      await prepared.sessions[role].build();
    }
    lifecycle(context, 'completed', prepared.manifest.integrity.digest, check);
    return { manifestPath: prepared.manifestPath, status: 'build-returned-not-runtime-acceptance' };
  } catch {
    const reason = failRun(context);
    throw new Error(`ISOLATED_BUILD_FAILED_${reason}`);
  }
}

// Tests can replace phases without importing compilers or touching the filesystem.
export async function runIsolationBuild(options, {
  prepare = prepareIsolationBuild, verify = verifyPrepared, execute = executeIsolationBuild,
} = {}) {
  const prepared = await prepare(validateOptions(options));
  try {
    await verify(prepared);
    return await execute(prepared);
  } catch {
    let reason = 'OWNERSHIP_UNAVAILABLE_SCENE_RETAINED';
    try { reason = failRun(contextFor(prepared.layout, prepared.manifest.payload.runId)); } catch { /* No unsafe fallback writes. */ }
    throw new Error(`BUILD_REFUSED_OR_FAILED_${reason}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const result = await runIsolationBuild(readIsolationOptions());
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } catch {
    process.stderr.write('ISOLATED_BUILD_REFUSED_OR_FAILED; retain run directory\n');
    process.exitCode = 1;
  }
}
