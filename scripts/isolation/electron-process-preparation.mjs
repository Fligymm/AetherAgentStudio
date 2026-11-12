import fs from 'node:fs';
import { createHash } from 'node:crypto';
import process from 'node:process';
import { Buffer } from 'node:buffer';
import { absolute, canonical, inspectPath } from './infrastructure.mjs';
import { prepareElectronLaunch } from './electron-launch-preparation.mjs';

const digest = (value) => createHash('sha256').update(value).digest('hex');
const seal = (payload) => ({ payload, integrity: { algorithm: 'sha256',
  digest: digest(canonical(payload)) } });
const nativeIO = {
  inspect: inspectPath, stat: (file) => fs.lstatSync(file, { bigint: true }),
  open: (file) => fs.openSync(file, 'r'),
  fstat: (fd) => fs.fstatSync(fd, { bigint: true }),
  read: (fd, buffer) => fs.readSync(fd, buffer, 0, buffer.length, null),
  close: (fd) => fs.closeSync(fd),
};
const identity = (s) => [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs, s.birthtimeNs].map(String);
const canonicalPath = (file) => {
  if (absolute(file) !== file) throw new Error('NONCANONICAL_PATH');
  return file;
};

// Read-only, no version probe. inspectPath checks ancestors and Windows reparse attributes.
function readExecutable(file, io) {
  let fd;
  try {
    if (io.inspect(file) !== file) throw new Error();
    const before = io.stat(file);
    if (!before.isFile() || before.isSymbolicLink() || before.size <= 0n
      || before.size > 512n * 1024n * 1024n) throw new Error();
    fd = io.open(file);
    if (canonical(identity(before)) !== canonical(identity(io.fstat(fd)))) throw new Error();
    const hash = createHash('sha256'), buffer = Buffer.alloc(64 * 1024);
    let total = 0, count;
    while ((count = io.read(fd, buffer)) !== 0) {
      if (!Number.isInteger(count) || count < 0 || count > buffer.length) throw new Error();
      total += count;
      if (total > Number(before.size)) throw new Error();
      hash.update(buffer.subarray(0, count));
    }
    if (total !== Number(before.size) || io.inspect(file) !== file
      || canonical(identity(before)) !== canonical(identity(io.fstat(fd)))
      || canonical(identity(before)) !== canonical(identity(io.stat(file)))) throw new Error();
    return seal({
      schema: 'aas-electron-executable/1', path: file, size: total,
      sha256: hash.digest('hex'), fileIdentity: identity(before),
      packageVersion: 'NOT_OBSERVED', digitalSignature: 'NOT_VERIFIED',
      sourceAuthentication: 'NOT_VERIFIED',
    });
  } finally { if (fd !== undefined) io.close(fd); }
}

export function bindElectronExecutable(file, io = nativeIO) {
  canonicalPath(file);
  try { return readExecutable(file, io); }
  catch { throw new Error('ELECTRON_EXECUTABLE_UNVERIFIABLE'); }
}

function verifyExecutable(binding, io) {
  canonical(binding);
  if (!binding || canonical(seal(binding.payload)) !== canonical(binding))
    throw new Error('EXECUTABLE_BINDING_INTEGRITY');
  const observed = bindElectronExecutable(binding.payload.path, io);
  if (canonical(observed) !== canonical(binding)) throw new Error('ELECTRON_EXECUTABLE_CHANGED');
}

// Explicit whitelist only; no PATH, user profile, proxy, credentials or runtime switches.
export function restrictedEnvironment(source, isolation, platform) {
  canonical(source);
  if (!source || typeof source !== 'object' || Array.isArray(source))
    throw new Error('INVALID_ENVIRONMENT');
  const allowed = platform === 'win32' ? ['SystemRoot', 'WINDIR', 'TEMP', 'TMP'] : [];
  const env = {};
  const seen = new Set();
  for (const [key, value] of Object.entries(source)) {
    const name = allowed.find((item) => item.toLowerCase() === key.toLowerCase());
    if (!name) continue;
    if (seen.has(name)) throw new Error('DUPLICATE_ENVIRONMENT_NAME');
    seen.add(name);
    if (absolute(value, platform) !== value) throw new Error('NONCANONICAL_ENVIRONMENT_PATH');
    env[name] = value;
  }
  if (platform === 'win32') {
    if (!env.SystemRoot || !env.WINDIR || env.SystemRoot !== env.WINDIR)
      throw new Error('WINDOWS_BASE_ENVIRONMENT_REQUIRED');
  }
  env.AAS_ELECTRON_ISOLATION = isolation;
  return env;
}

// Caller supplies trusted parent data. No spawn function, CLI, or launch authorization.
export function prepareElectronProcess(prepared, outputBinding, executableBinding, options,
  { io = nativeIO, launchDependencies = {} } = {}) {
  canonical(options);
  if (!options || Object.keys(options).sort().join(',') !== 'cwd,environment,platform'
    || !['win32', 'linux', 'darwin'].includes(options.platform))
    throw new Error('EXPLICIT_PROCESS_OPTIONS_REQUIRED');
  // Cross-platform preparation would validate paths with the wrong host semantics.
  if (options.platform !== process.platform) throw new Error('HOST_PLATFORM_REQUIRED');
  const cwd = canonicalPath(options.cwd);
  if (cwd !== prepared.layout.root || io.inspect(cwd) !== cwd || !io.stat(cwd).isDirectory())
    throw new Error('ISOLATED_CWD_REQUIRED');
  const launch = prepareElectronLaunch(prepared, outputBinding, launchDependencies);
  const env = restrictedEnvironment(options.environment,
    launch.environmentPatch.AAS_ELECTRON_ISOLATION, options.platform);
  // Temporary files must not fall back to an inherited or shared profile.
  if (options.platform === 'win32') {
    env.TEMP = prepared.layout.directories.userData;
    env.TMP = prepared.layout.directories.userData;
  }
  verifyExecutable(executableBinding, io);
  // Final output recheck before handing out the description; still not atomic with launch.
  prepareElectronLaunch(prepared, outputBinding, launchDependencies);
  return {
    status: 'NOT_RUN', authorized: false,
    executable: executableBinding.payload.path, args: [launch.mainEntry],
    options: { cwd, env, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
    outputBindingDigest: outputBinding.integrity.digest,
    executableBindingDigest: executableBinding.integrity.digest,
    // Do not log options.env. This separate summary contains no environment values.
    evidence: { environmentNames: Object.keys(env).sort(), processTree: 'UNKNOWN',
      packageVersion: 'NOT_OBSERVED', digitalSignature: 'NOT_VERIFIED',
      sourceAuthentication: 'NOT_VERIFIED' },
    remainingGates: ['PARENT_TRUST', 'EXTERNAL_MODULE_RESOLUTION',
      'PROCESS_TREE_OBSERVATION', 'EVIDENCE_ARCHIVE', 'SEPARATE_EXECUTION_AUTHORIZATION'],
  };
}
