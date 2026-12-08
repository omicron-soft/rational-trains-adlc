import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { systemRoot } from '../../lib/system-root.mjs';

const AT = ['--project', 'example-project', '--region', 'europe-west1'];
const WARNING = 'WARNING: Setting IAM policy failed, try "gcloud beta run services add-iam-policy-binding --region=europe-west1 --member=allUsers --role=roles/run.invoker rt-telemetry"';

/** deploy.sh on a copy of its paths, with stand-in git, bq and gcloud; gcloud's run deploy warns as a refused allUsers grant does. */
function deploy({ iamOff = '', invoker = '' }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'telemetry-deploy-395-'));
  try {
    const system = path.join(dir, 'system');
    for (const part of ['lib', 'quality', 'train', 'cloud-reviewer/lib/scrub.mjs', 'VERSION', 'settings.defaults.conf']) fs.cpSync(path.join(systemRoot(), part), path.join(system, part), { recursive: true });
    const bin = path.join(dir, 'bin');
    fs.mkdirSync(bin);
    const log = path.join(dir, 'calls.log');
    const logged = `printf '%s\\n' "$*" >> "${log}"\n`;
    fs.writeFileSync(path.join(bin, 'git'), '#!/usr/bin/env bash\n[ "$3" != rev-parse ] || echo abc1234\n', { mode: 0o755 });
    fs.writeFileSync(path.join(bin, 'bq'), `#!/usr/bin/env bash\n${logged}`, { mode: 0o755 });
    fs.writeFileSync(
      path.join(bin, 'gcloud'),
      `#!/usr/bin/env bash
${logged}case "$1 $2 $3" in
  "run deploy rt-telemetry") echo '${WARNING}' >&2 ;;
  "run services describe") case "$*" in *invoker-iam-disabled*) echo '${iamOff}' ;; *) echo https://rt-telemetry-abc123-ew.a.run.app ;; esac ;;
  "run services get-iam-policy") echo '${invoker}' ;;
esac
`,
      { mode: 0o755 },
    );
    const r = spawnSync('bash', [path.join(system, 'quality/telemetry/deploy.sh'), ...AT], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }, encoding: 'utf8', timeout: 60_000 });
    return { status: r.status, out: r.stdout, err: r.stderr, calls: fs.readFileSync(log, 'utf8').trim().split('\n') };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// protects: a receiver left closed (every request 403) reported as deployed, as on #392 item 3.3
test('#395 deploy.sh exits 1 with the person\'s command when --allow-unauthenticated only warned', () => {
  const closed = deploy({});
  assert.equal(closed.status, 1, closed.err);
  assert.match(closed.err, /^!! rt-telemetry deployed at https:\/\/rt-telemetry-abc123-ew\.a\.run\.app, commit abc1234, and closed: .*answers 403/m);
  assert.ok(closed.err.includes('gcloud run services add-iam-policy-binding rt-telemetry --project example-project --region europe-west1 --member=allUsers --role=roles/run.invoker'), closed.err);
  assert.ok(closed.err.includes('gcloud run services update rt-telemetry --project example-project --region europe-west1 --no-invoker-iam-check'));
  assert.doesNotMatch(closed.out, /^== rt-telemetry deployed/m);
  assert.match(closed.out, /== the grants .* needs, made by a person/, 'the rest of the steps still printed');
  assert.deepEqual(closed.calls.filter((c) => /add-iam-policy-binding|set-iam-policy|services update/.test(c)), [], 'nothing opened by the script');
  assert.ok(closed.calls.some((c) => c.startsWith('run services get-iam-policy rt-telemetry --project example-project --region europe-west1 ')), 'the policy read');

  for (const open of [{ invoker: 'allUsers' }, { iamOff: 'true' }]) {
    const r = deploy(open);
    assert.equal(r.status, 0, `${JSON.stringify(open)}: ${r.err}`);
    assert.match(r.out, /^== rt-telemetry deployed at https:\/\/rt-telemetry-abc123-ew\.a\.run\.app, commit abc1234/m);
    assert.doesNotMatch(r.err, /^!!/m);
  }
});
