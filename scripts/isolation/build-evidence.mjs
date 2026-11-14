import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { Buffer } from 'node:buffer';
import { canonical, inspectPath, inputRecord } from './infrastructure.mjs';

export const evidenceDigest = (value) => createHash('sha256').update(canonical(value)).digest('hex');
const hash = (value) => createHash('sha256').update(value).digest('hex');

// Values of strings (including define/plugin options) are hashed, never logged.
// Function source is bound; closure captures, native implementations and runtime
// effects cannot be reconstructed from Function#toString and remain uncovered.
export function normalizeConfiguration(value) {
  const seen = new Map();
  let count = 0;
  function visit(item, location, depth) {
    if (++count > 20000 || depth > 24) throw new Error('CONFIGURATION_EVIDENCE_LIMIT');
    if (item === undefined) return { type: 'undefined' };
    if (item === null || typeof item === 'boolean') return item;
    if (typeof item === 'number') {
      if (!Number.isFinite(item)) throw new Error('CONFIGURATION_NUMBER');
      return { type: 'number', value: String(item) };
    }
    if (typeof item === 'string') return { type: 'string', bytes: Buffer.byteLength(item), sha256: hash(item) };
    if (typeof item === 'function')
      return { type: 'function-source', sha256: hash(Function.prototype.toString.call(item)) };
    if (typeof item !== 'object') throw new Error('UNSUPPORTED_CONFIGURATION_VALUE');
    if (seen.has(item)) return { type: 'reference', to: seen.get(item) };
    seen.set(item, location);
    if (item instanceof RegExp) return { type: 'regexp', sha256: hash(item.toString()) };
    if (Object.getOwnPropertySymbols(item).length) throw new Error('CONFIGURATION_SYMBOL_KEYS');
    const descriptors = Object.getOwnPropertyDescriptors(item);
    const keys = Object.keys(descriptors).filter((key) => !Array.isArray(item) || key !== 'length').sort();
    const properties = keys.map((key, i) => {
      const d = descriptors[key];
      // Vite 8 exposes `rollupOptions` as an alias getter for `rolldownOptions`.
      // Allow only that exact alias; arbitrary accessors remain refused.
      let value;
      if (Object.hasOwn(d, 'value')) value = d.value;
      else if (key === 'rollupOptions' && Object.hasOwn(descriptors, 'rolldownOptions')
        && Object.hasOwn(descriptors.rolldownOptions, 'value'))
        value = descriptors.rolldownOptions.value;
      else throw new Error('CONFIGURATION_ACCESSOR_UNSUPPORTED');
      return { keySha256: hash(key), value: visit(value, `${location}/${i}`, depth + 1) };
    });
    const proto = Object.getPrototypeOf(item);
    // Resolved Vite 8 configurations contain trusted internal class instances
    // (for example BuiltinPlugin). Their own data properties are bound, while
    // arbitrary accessors are still refused below.
    let className;
    if (!Array.isArray(item) && proto !== Object.prototype && proto !== null) {
      const constructor = Object.getOwnPropertyDescriptor(proto, 'constructor')?.value;
      className = constructor?.name;
      if (typeof className !== 'string' || !/^[A-Za-z_$][0-9A-Za-z_$]{0,80}$/u.test(className))
        throw new Error('CONFIGURATION_OBJECT_UNSUPPORTED');
    }
    return { type: Array.isArray(item) ? 'array' : className ? 'class' : 'object',
      ...(className ? { constructor: className } : {}),
      ...(Array.isArray(item) ? { length: item.length } : {}), properties };
  }
  return visit(value, '$', 0);
}

export function environmentEvidence(env = process.env) {
  // Only these known names are reported. Never record a complete environment.
  if (Object.keys(env).some((name) => /^VITE_/iu.test(name))
    || env.NODE_OPTIONS || (env.NODE_ENV && env.NODE_ENV !== 'production'))
    throw new Error('UNDECLARED_BUILD_ENVIRONMENT');
  return { nodeEnv: env.NODE_ENV ?? 'unset',
    secrets: Object.fromEntries(['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GITHUB_TOKEN']
      .map((name) => [name, Boolean(env[name])])) };
}

export function toolchainEvidence(repository, env = process.env) {
  const require = createRequire(path.join(repository, 'package.json'));
  const packages = {};
  for (const name of ['typescript', 'vite', 'electron']) {
    try {
      const file = inspectPath(require.resolve(`${name}/package.json`));
      const data = fs.readFileSync(file);
      const version = JSON.parse(data).version;
      if (typeof version !== 'string' || !/^[0-9][0-9A-Za-z.+-]{0,79}$/u.test(version))
        throw new Error('PACKAGE_VERSION_INVALID');
      packages[name] = { version, packageJsonSha256: hash(data) };
    } catch { packages[name] = { missing: true }; }
  }
  const npm = /^npm\/([0-9.]+)(?: |$)/u.exec(env.npm_config_user_agent ?? '')?.[1];
  return { node: process.versions.node, npm: npm ? { version: npm, source: 'npm-user-agent-unverified' }
    : { missing: true }, packages,
  files: ['package.json', 'package-lock.json', 'scripts/isolation/build-entry.mjs',
    'scripts/isolation/build-config.mjs', 'scripts/isolation/build-evidence.mjs',
    'scripts/isolation/run-lifecycle.mjs', 'scripts/isolation/infrastructure.mjs',
    'vite.config.ts', 'vite.preload.config.ts', 'tsconfig.electron.json']
    .map((file) => inputRecord(repository, file)) };
}

export function resolvedViteEvidence(config) {
  for (const key of ['root', 'mode', 'base', 'build', 'plugins', 'resolve', 'css'])
    if (config[key] === undefined) throw new Error('REQUIRED_RESOLVED_CONFIGURATION_MISSING');
  if (!Array.isArray(config.plugins) || !config.plugins.length) throw new Error('PLUGIN_CONFIGURATION_MISSING');
  if (Object.keys(config.env ?? {}).some((key) => !['MODE', 'BASE_URL', 'DEV', 'PROD'].includes(key)))
    throw new Error('UNDECLARED_VITE_ENVIRONMENT');
  const fields = ['root', 'base', 'mode', 'publicDir', 'cacheDir', 'envDir', 'resolve',
    'css', 'json', 'html', 'assetsInclude', 'define', 'esbuild', 'oxc', 'build',
    'plugins', 'worker', 'experimental', 'environments', 'ssr', 'optimizeDeps'];
  return normalizeConfiguration(Object.fromEntries(fields.map((key) => [key, config[key]])));
}

export function buildEvidence(configurations, sessions, toolchain, environment,
  { resolvedVite } = {}) {
  if (!sessions?.renderer?.config || !sessions?.preload?.config
    || !toolchain?.node || !toolchain.packages?.typescript?.version || !toolchain.packages?.vite?.version)
    throw new Error('BUILD_EVIDENCE_INCOMPLETE');
  // Resolved Vite config mutates during a build (Vite 8 turns hook metadata into
  // accessors), so callers must retain a pre-build snapshot. Never re-read it later.
  const resolved = resolvedVite ?? {
    renderer: resolvedViteEvidence(sessions.renderer.config),
    preload: resolvedViteEvidence(sessions.preload.config),
  };
  const value = { schema: 'aas-build-configuration/2',
    entry: 'scripts/isolation/build-entry.mjs', mode: 'production',
    outputs: configurations.expectedOutputs,
    allowedOutputDirectories: {
      main: configurations.main.options.outDir,
      renderer: configurations.renderer.build.outDir,
      preload: configurations.preload.build.outDir,
    },
    compiler: normalizeConfiguration(configurations.main),
    inlineVite: normalizeConfiguration({ renderer: configurations.renderer, preload: configurations.preload }),
    resolvedVite: resolved,
    toolchain, environment,
    uncovered: ['plugin-closure-captures', 'native-function-implementations', 'node_modules-content',
      'os-filesystem-behavior', 'external-tools', 'undeclared-plugin-environment-reads',
      'hash-is-not-authentication', 'snapshots-are-not-filesystem-locks'] };
  return { ...value, configurationDigest: evidenceDigest(value) };
}
