/**
 * CommutePro — Master Unified Test Runner
 *
 * Runs all test suites in sequence and prints a comprehensive consolidated report:
 *   1. test_code_gs_suite.js       (38 tests: backend security, headers, Option A, timers, refunds)
 *   2. test_workflow.js            (56 tests: full operational workflow, routes, pools, triggers)
 *   3. test_phase1_audit_suite.js  (10 tests: corridor detours, multi-stop routing, independent legs, fraud prevention)
 *   4. test_frontend_suite.js      (13 tests: Rider Panel index.html & Admin Panel admin.html VM DOM sync)
 */

const { spawnSync } = require('child_process');
const path = require('path');

const suites = [
  { name: 'Backend Security & Google Sheets Data Integrity', file: 'test_code_gs_suite.js' },
  { name: 'Core Operational Workflow & Trigger Suite', file: 'test_workflow.js' },
  { name: 'Route-Based Pooling, Detour & Fraud Prevention Suite', file: 'test_phase1_audit_suite.js' },
  { name: 'Frontend Panels Integration & DOM Compilation Suite', file: 'test_frontend_suite.js' },
  { name: 'Integration & Hardening Suite (days, registration, messages, fleet)', file: 'test_integration_suite.js' },
  { name: 'Test-Environment & Route-Proposal Suite (seed interlocks, id uniqueness)', file: 'test_testenv_suite.js' }
];

console.log('================================================================');
console.log('       COMMUTEPRO PHASE 1 — MASTER UNIFIED TEST SUITE          ');
console.log('================================================================\n');

let totalSuitesPassed = 0;
let totalSuitesFailed = 0;
const results = [];

suites.forEach((s, idx) => {
  console.log(`\n[${idx + 1}/${suites.length}] Running: ${s.name} (${s.file})...`);
  const startTime = Date.now();
  const res = spawnSync(process.execPath, [path.join(__dirname, s.file)], {
    cwd: __dirname,
    encoding: 'utf8'
  });
  const duration = ((Date.now() - startTime) / 1000).toFixed(2);

  // Print output
  if (res.stdout) console.log(res.stdout.trim());
  if (res.stderr) console.error(res.stderr.trim());

  if (res.status === 0) {
    console.log(`\n--> ${s.name}: PASSED (${duration}s)`);
    totalSuitesPassed++;
    results.push({ name: s.name, file: s.file, status: 'PASSED', duration: duration });
  } else {
    console.error(`\n--> ${s.name}: FAILED (exit code ${res.status}) (${duration}s)`);
    totalSuitesFailed++;
    results.push({ name: s.name, file: s.file, status: 'FAILED', duration: duration });
  }
});

console.log('\n================================================================');
console.log('                     TEST SUMMARY REPORT                        ');
console.log('================================================================');
results.forEach(r => {
  const badge = r.status === 'PASSED' ? '[PASS]' : '[FAIL]';
  console.log(`  ${badge} ${r.name.padEnd(55)} (${r.duration}s)`);
});
console.log('----------------------------------------------------------------');
console.log(`TOTAL SUITES:  ${suites.length}`);
console.log(`PASSED:        ${totalSuitesPassed}`);
console.log(`FAILED:        ${totalSuitesFailed}`);
console.log('================================================================\n');

if (totalSuitesFailed > 0) {
  process.exit(1);
} else {
  console.log('ALL TESTS PASSED PERFECTLY! Code is verified and staging-ready.\n');
  process.exit(0);
}
