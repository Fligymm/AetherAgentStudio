/* global process, console */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const temp = path.join(root, 'out', 'nsis-temp');
const cache = path.join(root, 'out', 'eb-cache');
fs.mkdirSync(temp, { recursive: true });
fs.mkdirSync(cache, { recursive: true });

const cli = path.join(root, 'node_modules', 'electron-builder', 'cli.js');
if (!fs.existsSync(cli)) {
  console.error(`electron-builder CLI not found: ${cli}`);
  process.exit(1);
}

const signingRequested = ['1', 'true', 'on', 'yes'].includes(
  (process.env.AAS_CODE_SIGNING ?? '0').trim().toLowerCase(),
);
const certificateConfigured = Boolean(
  process.env.CSC_LINK || process.env.WIN_CSC_LINK || process.env.CSC_NAME,
);

if (signingRequested && !certificateConfigured) {
  console.error(
    'AAS_CODE_SIGNING is enabled, but no signing identity is configured. ' +
      'Set CSC_LINK/WIN_CSC_LINK (PFX path) and CSC_KEY_PASSWORD, or CSC_NAME for a certificate store entry. ' +
      'Refusing to produce an unsigned artifact while signing was requested.',
  );
  process.exit(1);
}

const env = {
  ...process.env,
  TEMP: temp,
  TMP: temp,
  ELECTRON_BUILDER_CACHE: cache,
  ELECTRON_BUILDER_BINARIES_MIRROR:
    process.env.ELECTRON_BUILDER_BINARIES_MIRROR ??
    'https://npmmirror.com/mirrors/electron-builder-binaries/',
  ELECTRON_MIRROR: process.env.ELECTRON_MIRROR ?? 'https://npmmirror.com/mirrors/electron/',
  CSC_IDENTITY_AUTO_DISCOVERY: signingRequested
    ? (process.env.CSC_IDENTITY_AUTO_DISCOVERY ?? 'true')
    : 'false',
};

const builderArgs = [
  cli,
  '--win',
  'nsis',
  '--x64',
  '--publish',
  'never',
  `--config.win.signAndEditExecutable=${signingRequested ? 'true' : 'false'}`,
  ...process.argv.slice(2),
];

console.log(
  signingRequested
    ? 'AAS signing policy: signing requested; electron-builder will sign app and installer with the configured identity.'
    : 'AAS signing policy: unsigned build (default); no Authenticode certificate is used.',
);

const result = spawnSync(process.execPath, builderArgs, {
  cwd: root,
  env,
  stdio: 'inherit',
});
process.exit(result.status ?? 1);