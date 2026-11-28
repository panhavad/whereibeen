#!/usr/bin/env node
// Runs the unit + security test suites and the dependency audit, then writes
// reports/TEST_REPORT.md (human readable) and reports/test-results.json (raw Vitest output).
// Usage: npm run test:report   (exit code is non-zero when a test or the audit fails)
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'reports');
const RESULTS = join(OUT, 'test-results.json');
const isWin = process.platform === 'win32';
mkdirSync(OUT, { recursive: true });

const run = (cmd, args) => spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8', shell: isWin, maxBuffer: 64 * 1024 * 1024 });
const git = (args) => {
  try {
    return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
};

console.log('Running unit and security tests…');
const vitest = run('npx', ['vitest', 'run', '--reporter=default', '--reporter=json', `--outputFile.json=${RESULTS}`]);
process.stdout.write(vitest.stdout || '');
process.stderr.write(vitest.stderr || '');

console.log('Running dependency audit (production dependencies)…');
const auditRun = run('npm', ['audit', '--omit=dev', '--json']);
let audit = null;
try {
  audit = JSON.parse(auditRun.stdout);
} catch {
  audit = null;
}
const vulns = audit?.metadata?.vulnerabilities || null;
const auditBlocking = vulns ? vulns.high + vulns.critical : null;

const results = JSON.parse(readFileSync(RESULTS, 'utf8'));
// Keep the committed report free of machine-specific absolute paths.
for (const f of results.testResults) f.name = relative(ROOT, f.name).replaceAll('\\', '/');
writeFileSync(RESULTS, `${JSON.stringify(results, null, 2)}\n`);
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const files = results.testResults.map((f) => {
  const tests = f.assertionResults;
  const failed = tests.filter((t) => t.status === 'failed');
  return {
    file: f.name,
    passed: tests.filter((t) => t.status === 'passed').length,
    failed: failed.length,
    skipped: tests.filter((t) => t.status === 'skipped' || t.status === 'pending').length,
    ms: Math.max(0, (f.endTime || 0) - (f.startTime || 0)),
    failures: failed.map((t) => `${t.fullName}: ${(t.failureMessages || []).join(' ').split('\n')[0]}`),
  };
});
const total = {
  tests: results.numTotalTests,
  passed: results.numPassedTests,
  failed: results.numFailedTests,
  skipped: results.numPendingTests + (results.numTodoTests || 0),
};
const testsOk = vitest.status === 0 && results.success && total.failed === 0 && results.numTotalTestSuites > 0;
// The audit needs the npm registry; when it is unreachable the report is INCOMPLETE, not PASS.
const verdict = !testsOk || auditBlocking > 0 ? 'FAIL' : auditBlocking === null ? 'INCOMPLETE' : 'PASS';
const ok = verdict === 'PASS';

const SUITES = {
  'tests/flightParser.test.js': 'Gmail flight extraction (schema.org + multilingual text)',
  'tests/gmail.test.js': 'Gmail search queries and MIME decoding',
  'tests/googleRedirect.test.js': 'Google OAuth redirect flow',
  'tests/merge.test.js': 'Flight merge / de-duplication and stats',
  'tests/timeline.test.js': 'Google Maps Timeline import',
  'tests/tour.test.js': 'Onboarding tour (first-login + replay)',
  'tests/ui.test.js': 'No-emoji UI, SVG flags, input icons',
  'tests/security.test.js': 'Security: CSP/headers, cache policy, container, secrets, escaping',
  'tests/server.test.js': 'Accounts API: first admin, approval, roles, 2FA, licenses, expiry, Google SSO, CSRF, rate limits',
};

const md = `# Test report

| | |
| --- | --- |
| **Result** | ${verdict} |
| **App version** | v${pkg.version} · build ${git(['rev-list', '--count', 'HEAD']) || '?'} · ${git(['rev-parse', '--short', 'HEAD']) || 'dev'} |
| **Generated** | ${new Date().toISOString()} |
| **Node.js** | ${process.version} |
| **Tests** | ${total.passed} passed, ${total.failed} failed, ${total.skipped} skipped (${total.tests} total) |
| **Dependency audit** | ${vulns ? `${vulns.critical} critical, ${vulns.high} high, ${vulns.moderate} moderate, ${vulns.low} low (production dependencies)` : 'not available (offline?)'} |

Regenerate with \`npm run test:report\`. Raw Vitest output: [test-results.json](./test-results.json).

## Suites

| Suite | Covers | Passed | Failed | Skipped | Time |
| --- | --- | ---: | ---: | ---: | ---: |
${files.map((f) => `| \`${f.file}\` | ${SUITES[f.file] || ''} | ${f.passed} | ${f.failed} | ${f.skipped} | ${(f.ms / 1000).toFixed(2)}s |`).join('\n')}

## Security testing

- **Static checks** (\`tests/security.test.js\`): strict Content-Security-Policy and hardening headers from the Node server, no-store caching for HTML / service worker / version metadata, port 80 as an unprivileged user, a single base image, no auto-updater, compose builds locally with no published host ports on the external \`tunnel_net\` network, no tracked \`.env\` files / databases / private keys / hard-coded credentials, HTML output escaping.
- **Live API checks** (\`tests/server.test.js\`): first-user-admin rule, approval gating, admin-only endpoints, last-admin protection, password reset revoking sessions, 2FA with replay protection and single-use recovery codes, single-use license keys stored as hashes (not usable by pending or non-expiring accounts), write-only encrypted Google client secret, OAuth state binding, account pre-hijacking protection, CSRF blocking, login rate limiting that a spoofed X-Forwarded-For cannot bypass, malformed cookies, path traversal.
- **Dependency audit**: \`npm audit --omit=dev --audit-level=high\` (also runs in CI and inside the Docker build; a high or critical finding blocks the image).
${files.some((f) => f.failures.length) ? `\n## Failures\n\n${files.flatMap((f) => f.failures.map((x) => `- \`${f.file}\` ${x}`)).join('\n')}\n` : ''}`;

writeFileSync(join(OUT, 'TEST_REPORT.md'), md);
console.log(`\nReport written to ${relative(ROOT, join(OUT, 'TEST_REPORT.md'))} — ${verdict}`);
process.exit(ok ? 0 : verdict === 'INCOMPLETE' ? 2 : 1);
