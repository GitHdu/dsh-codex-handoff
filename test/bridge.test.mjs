import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-bridge-test-'));
process.env.DSH_HOME = path.join(tmp, 'dsh');
process.env.DSH_BRIDGE_HOME = path.join(tmp, 'state');
delete process.env.DSH_BRIDGE_PROFILE;

const bridge = await import('../bin/bridge.mjs');
const profilesDir = path.join(tmp, 'dsh', 'profiles');

function writeProfile(name, content) {
  const dir = path.join(profilesDir, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'cordis.patch.yml'), content);
}

const desktopPatch = `- id: llm-pi-ai
  config:
    providers:
      openmind:
        apiKeyEnv: OPENMIND_KEY
`;

const webPatch = (model = 'deepseek-v4-flash') => `- id: agent-default-model
  config:
    provider: default
    model: ${model}
- id: llm-pi-ai
  config:
    providers:
      default:
        apiKeyEnv: DEFAULT_API_KEY
`;

writeProfile('desktop', desktopPatch);
writeProfile('web', webPatch());

after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('detectSourceProfile skips an incomplete desktop profile and picks web', () => {
  assert.equal(bridge.detectSourceProfile(), 'web');
  assert.equal(bridge.analyzeProfilePatch(desktopPatch).hasAgentDefaultModel, false);
  assert.equal(bridge.analyzeProfilePatch(webPatch()).providerDefined, true);
});

test('ensureModelPatch regenerates when the source changes even if the cache is newer', () => {
  const first = bridge.ensureModelPatch();
  assert.equal(first.sourceProfile, 'web');
  assert.equal(first.provider, 'default');
  assert.equal(first.model, 'deepseek-v4-flash');
  assert.ok(first.patchPath);

  const future = new Date(Date.now() + 60_000);
  fs.utimesSync(first.patchPath, future, future);
  writeProfile('web', webPatch('deepseek-v4-pro'));

  const second = bridge.ensureModelPatch();
  assert.equal(second.model, 'deepseek-v4-pro');
  const written = fs.readFileSync(second.patchPath, 'utf8');
  assert.match(written, /model:\s*deepseek-v4-pro/);
  assert.match(written, /- id: agent-default-model/);
  assert.match(written, /^\s+default:\s*$/m);
});

test('DSH_BRIDGE_PROFILE overrides profile detection', () => {
  writeProfile(
    'headless',
    `- id: agent-default-model
  config:
    provider: custom
    model: custom-model
- id: llm-pi-ai
  config:
    providers:
      custom:
        apiKeyEnv: CUSTOM_KEY
`,
  );
  process.env.DSH_BRIDGE_PROFILE = 'headless';
  try {
    assert.equal(bridge.detectSourceProfile(), 'headless');
    assert.equal(bridge.ensureModelPatch().sourceProfile, 'headless');
  } finally {
    delete process.env.DSH_BRIDGE_PROFILE;
  }
});

test('buildDshArgs forwards --session as --session-id', () => {
  const patch = { patchPath: path.join(tmp, 'model.patch.yml') };
  const args = bridge.buildDshArgs(
    patch,
    { session: 'session-abc', task: 'continue' },
    { sessionId: null },
  );
  const idx = args.indexOf('--session-id');
  assert.ok(idx >= 0);
  assert.equal(args[idx + 1], 'session-abc');
  assert.equal(args.at(-1), 'continue');

  const fresh = bridge.buildDshArgs(patch, { task: 'hello' }, { sessionId: null });
  assert.equal(fresh.includes('--session-id'), false);
});

test('findSessionWorkspace reuses the workspace recorded for a session', () => {
  const runsDir = path.join(tmp, 'state', 'runs');
  fs.mkdirSync(runsDir, { recursive: true });
  fs.writeFileSync(
    path.join(runsDir, 'r1.json'),
    JSON.stringify({ sessionId: 'session-abc', workspace: tmp, createdAt: '2026-12-15T00:00:00.000Z' }),
  );
  assert.equal(bridge.findSessionWorkspace('session-abc'), tmp);
  assert.equal(bridge.findSessionWorkspace('session-missing'), null);
});
