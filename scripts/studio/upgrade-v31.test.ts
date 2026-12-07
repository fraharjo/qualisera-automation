import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  approveAllVisibleCandidates,
  buildApprovedAcRequirementText,
  parseCandidatesFromText,
  sortCandidatesForReview,
  updateCandidateDecision,
  validateCandidateGate
} from './candidate-gate';
import { deriveScenarioTags } from './validator';
import { runCheckGenerated } from '../check-generated';
import { extractReconFromContent } from './web-recon';
import { compileApprovedSuite } from './suite-compiler';
import { CandidateAC, DraftScenario, StudioDraft } from './types';

function makeCandidate(overrides: Partial<CandidateAC>): CandidateAC {
  return {
    id: 'CAND-01',
    expectedBehavior: 'Default behavior',
    evidence: 'Button "Pay"',
    basis: 'visible',
    status: 'PENDING',
    ...overrides
  };
}

function makeScenario(overrides: Partial<DraftScenario>): DraftScenario {
  return {
    id: 'POS-P01',
    acRef: 'AC-01',
    bucket: 'Positive',
    technique: 'EP',
    channel: 'UI',
    priority: 'p0',
    disposition: 'automated',
    typeTag: '@positive',
    title: 'Cashier completes cash payment',
    given: ['Cashier has an active shift'],
    when: ['Cashier submits payment'],
    then: ['Receipt is generated with paid status'],
    contracts: ['pos-pay-btn'],
    status: 'APPROVED',
    ...overrides
  };
}

function makeDraft(overrides: Partial<StudioDraft> = {}): StudioDraft {
  return {
    feature: 'pos-cashier',
    reqKey: 'REQ-POS-01',
    platform: 'web',
    inDevelopment: false,
    inputSourceType: 'screenshot',
    sourceText: 'Screenshot source',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    scenarios: [],
    openQuestions: [],
    candidates: [],
    ...overrides
  };
}

function runTest(name: string, fn: () => void): void {
  try {
    fn();
    console.log(`✅ PASS: ${name}`);
  } catch (err) {
    console.error(`❌ FAIL: ${name}`);
    throw err;
  }
}

// ---- 1. Candidate Gate Tests ----

runTest('sortCandidatesForReview places inferred candidates above visible candidates', () => {
  const sorted = sortCandidatesForReview([
    makeCandidate({ id: 'CAND-01', basis: 'visible' }),
    makeCandidate({ id: 'CAND-02', basis: 'inferred' }),
    makeCandidate({ id: 'CAND-03', basis: 'visible' }),
    makeCandidate({ id: 'CAND-04', basis: 'inferred' })
  ]);
  assert.deepEqual(
    sorted.map((c) => `${c.id}:${c.basis}`),
    ['CAND-02:inferred', 'CAND-04:inferred', 'CAND-01:visible', 'CAND-03:visible']
  );
});

runTest('approveAllVisibleCandidates approves only visible candidates and skips inferred', () => {
  const cands = [
    makeCandidate({ id: 'CAND-01', basis: 'visible', status: 'PENDING' }),
    makeCandidate({ id: 'CAND-02', basis: 'inferred', status: 'PENDING' }),
    makeCandidate({ id: 'CAND-03', basis: 'visible', status: 'REJECTED' })
  ];
  const updated = approveAllVisibleCandidates(cands);
  const c1 = updated.find((c) => c.id === 'CAND-01')!;
  const c2 = updated.find((c) => c.id === 'CAND-02')!;
  const c3 = updated.find((c) => c.id === 'CAND-03')!;
  assert.equal(c1.status, 'APPROVED');
  assert.equal(c1.approvedAcId, 'AC-01');
  assert.equal(c1.sourceNote, 'user-confirmed from CAND-01');
  assert.equal(c2.status, 'PENDING');
  assert.equal(c2.approvedAcId, undefined);
  assert.equal(c3.status, 'REJECTED');
});

runTest('validateCandidateGate blocks screenshot/URL input with pending or 0 approved candidates', () => {
  const draftPending = makeDraft({
    candidates: [
      makeCandidate({ id: 'CAND-01', basis: 'visible', status: 'APPROVED', approvedAcId: 'AC-01' }),
      makeCandidate({ id: 'CAND-02', basis: 'inferred', status: 'PENDING' })
    ]
  });
  const blockedPending = validateCandidateGate(draftPending);
  assert.equal(blockedPending.allowed, false);
  assert.deepEqual(blockedPending.pendingIds, ['CAND-02']);

  const draftAllRejected = makeDraft({
    candidates: [makeCandidate({ id: 'CAND-01', status: 'REJECTED' })]
  });
  const blockedZeroApproved = validateCandidateGate(draftAllRejected);
  assert.equal(blockedZeroApproved.allowed, false);

  const draftReady = makeDraft({
    candidates: [
      makeCandidate({ id: 'CAND-01', status: 'APPROVED', approvedAcId: 'AC-01' }),
      makeCandidate({ id: 'CAND-02', status: 'REJECTED' })
    ]
  });
  const allowedInteractive = validateCandidateGate(draftReady);
  assert.equal(allowedInteractive.allowed, true);
  assert.equal(allowedInteractive.approvedCount, 1);

  const allowedBatch = validateCandidateGate(draftPending, { mode: 'batch' });
  assert.equal(allowedBatch.allowed, true);

  const allowedAcInput = validateCandidateGate(null, { inputSourceType: 'ac' });
  assert.equal(allowedAcInput.allowed, true);
});

runTest('updateCandidateDecision marks linked scenarios STALE when candidate changes after generation', () => {
  const draft = makeDraft({
    candidates: [
      makeCandidate({
        id: 'CAND-01',
        expectedBehavior: 'Original behavior',
        status: 'APPROVED',
        approvedAcId: 'AC-01',
        sourceNote: 'user-confirmed from CAND-01'
      })
    ],
    scenarios: [
      makeScenario({ id: 'POS-P01', acRef: 'AC-01', status: 'APPROVED' }),
      makeScenario({ id: 'POS-P02', acRef: 'AC-02', status: 'APPROVED' })
    ]
  });

  const { draft: updated, staledScenarioIds } = updateCandidateDecision(draft, 'CAND-01', {
    expectedBehavior: 'Updated behavior after review'
  });

  assert.deepEqual(staledScenarioIds, ['POS-P01']);
  assert.equal(updated.scenarios.find((s) => s.id === 'POS-P01')?.status, 'STALE');
  assert.equal(updated.scenarios.find((s) => s.id === 'POS-P02')?.status, 'APPROVED');
});

runTest('buildApprovedAcRequirementText includes only approved candidates with user-confirmed attribution', () => {
  const text = buildApprovedAcRequirementText([
    makeCandidate({ id: 'CAND-01', expectedBehavior: 'Allow cash payment', status: 'APPROVED' }),
    makeCandidate({ id: 'CAND-02', expectedBehavior: 'Rejected crypto flow', status: 'REJECTED' })
  ]);
  assert.match(text, /AC-01 \(source: user-confirmed from CAND-01/);
  assert.doesNotMatch(text, /Rejected crypto flow/);
});

// ---- 2. Tag Taxonomy & check:generated Tests ----

runTest('deriveScenarioTags supports @edge and @SCREENSHOT-nn', () => {
  const tags = deriveScenarioTags(
    makeScenario({
      acRef: 'SCREENSHOT-01',
      bucket: 'Edge',
      typeTag: '@edge',
      priority: 'p1'
    })
  );
  assert.ok(tags.includes('@SCREENSHOT-01'));
  assert.ok(tags.includes('@edge'));
  assert.ok(tags.includes('@regression'));
});

runTest('check:generated accepts 7 @SCREENSHOT-nn scenarios with @edge without hitting @derived cap', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qualisera-v31-batch-'));
  try {
    const scenarios = Array.from({ length: 7 }, (_, i) => {
      const n = String(i + 1).padStart(2, '0');
      return `
  @SCREENSHOT-${n} @p1 @regression @automated @edge
  Scenario: Screen element ${n} validates boundary input
    Given cashier is on the POS screen
    When cashier interacts with element ${n}
    Then element ${n} displays deterministic state ${n}`;
    }).join('\n');

    fs.writeFileSync(
      path.join(tmpDir, 'pos-batch.feature'),
      `@REQ-POS-01 @feature-pos @web\nFeature: POS Batch Screenshot\n${scenarios}\n`
    );
    const matrixRows = Array.from(
      { length: 7 },
      (_, i) => `| POS-E0${i + 1} | SCREENSHOT-0${i + 1} | Screen element 0${i + 1} validates boundary input |`
    ).join('\n');
    fs.writeFileSync(
      path.join(tmpDir, 'test-matrix.md'),
      `# Matrix\n- Source: screenshot only (batch draft)\n- Coverage: screenshot coverage\n\n${matrixRows}\n`
    );

    const res = runCheckGenerated(tmpDir);
    assert.deepEqual(res.errors, []);
    assert.equal(res.derivedCount, 0);
    assert.equal(res.total, 7);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

runTest('check:generated FAILS when AC-less screenshot input emits @AC-01 without approval record', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qualisera-v31-no-approval-'));
  try {
    fs.writeFileSync(
      path.join(tmpDir, 'pos-unapproved.feature'),
      `@REQ-POS-01 @feature-pos @web
Feature: POS Unapproved Screenshot

  @AC-01 @p0 @smoke @automated @positive
  Scenario: Cashier adds item to order
    Given cashier is on the POS screen
    When cashier adds coffee to order
    Then order total increases by item price
`
    );
    fs.writeFileSync(
      path.join(tmpDir, 'test-matrix.md'),
      `# Matrix\n- Source: screenshot only\n\n| POS-P01 | AC-01 | Cashier adds item to order |\n`
    );

    const res = runCheckGenerated(tmpDir);
    assert.ok(res.errors.some((e) => /AC-less input.*must not emit @AC-nn/i.test(e)));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

runTest('check:generated PASSES when AC-less screenshot input emits @AC-01 WITH user-confirmed from CAND-01', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qualisera-v31-approved-'));
  try {
    fs.writeFileSync(
      path.join(tmpDir, 'pos-approved.feature'),
      `@REQ-POS-01 @feature-pos @web
Feature: POS Approved Screenshot

  @AC-01 @p0 @smoke @automated @positive
  Scenario: Cashier adds item to order
    Given cashier is on the POS screen
    When cashier adds coffee to order
    Then order total increases by item price
`
    );
    fs.writeFileSync(
      path.join(tmpDir, 'test-matrix.md'),
      `# Matrix\n- Source: screenshot (user-confirmed from CAND-01)\n\n| POS-P01 | AC-01 | Cashier adds item to order |\n`
    );

    const res = runCheckGenerated(tmpDir);
    assert.deepEqual(res.errors, []);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

runTest('check:generated PASSES for standard AC-based input (regression)', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qualisera-v31-ac-reg-'));
  try {
    fs.writeFileSync(
      path.join(tmpDir, 'login.feature'),
      `@REQ-AUTH-01 @feature-auth @web
Feature: Standard Login

  @AC-01 @p0 @smoke @automated @positive
  Scenario: User logs in with valid credentials
    Given user is on login page
    When user submits valid credentials
    Then user is redirected to dashboard
`
    );
    fs.writeFileSync(
      path.join(tmpDir, 'test-matrix.md'),
      `# Matrix\n- Source: Jira AUTH-101\n\n| AUTH-P01 | AC-01 | User logs in with valid credentials |\n`
    );

    const res = runCheckGenerated(tmpDir);
    assert.deepEqual(res.errors, []);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

runTest('parseCandidatesFromText ignores placeholder template lines like AC-01: ...', () => {
  const fallbackTemplate = [
    '[Screenshot tersimpan di: screen.png]',
    'Mode saat ini (cli) tidak memakai Vision API key.',
    'AC-01: ...',
    'AC-02: ...'
  ].join('\n');
  assert.deepEqual(parseCandidatesFromText(fallbackTemplate), []);
});

runTest('extractReconFromContent discovers selectors and compileApprovedSuite auto-binds methods & steps without TODO stubs', () => {
  const html = `
    <html lang="en">
      <head><title>POS Login</title></head>
      <body>
        <input data-testid="email-input" name="email" type="email" placeholder="Email address" required />
        <input id="password" name="password" type="password" placeholder="Password" required />
        <button data-testid="login-submit-btn">Sign In</button>
      </body>
    </html>
  `;
  const recon = extractReconFromContent('https://pos.example.test/login', 200, html);
  assert.ok(recon.elements.some((e) => e.selector === '[data-testid="email-input"]' && e.kind === 'input'));
  assert.ok(recon.elements.some((e) => e.selector === '#password' && e.kind === 'input'));
  assert.ok(recon.elements.some((e) => e.selector === '[data-testid="login-submit-btn"]' && e.kind === 'button'));

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'qualisera-autobind-'));
  try {
    const draft = makeDraft({
      feature: 'pos-login',
      platform: 'web',
      targetUrl: 'https://pos.example.test/login',
      inputSourceType: 'ac',
      scenarios: [
        makeScenario({
          id: 'LOGIN-P01',
          acRef: 'AC-01',
          title: 'Cashier signs in with valid credentials',
          given: ['User opens the login page'],
          when: [
            'User enters "cashier@example.test" into email input',
            'User clicks "Sign In" button'
          ],
          then: [
            'User is redirected to "/dashboard"',
            'Backend audit log records device fingerprint'
          ],
          contracts: ['pos-login-email-input', 'pos-login-submit-btn', 'pos-login-nonexistent-widget'],
          status: 'APPROVED'
        })
      ]
    });

    const compiled = compileApprovedSuite(tmpRoot, draft, { discoveredElements: recon.elements });
    const screenContent = fs.readFileSync(path.join(tmpRoot, 'generated/pos-login/pos-login.screen.ts'), 'utf-8');
    const stepsContent = fs.readFileSync(path.join(tmpRoot, 'generated/pos-login/pos-login.steps.ts'), 'utf-8');

    // Real discovered selectors & helper methods generated
    assert.match(screenContent, /\$\('\[data-testid="email-input"\]'\)/);
    assert.match(screenContent, /async open\(/);
    assert.match(screenContent, /async fillPosLoginEmailInput\(/);
    assert.match(screenContent, /async clickPosLoginSubmitBtn\(/);

    // Unmatched contract flagged for review
    assert.match(screenContent, /NEEDS REVIEW/);
    assert.equal(compiled.autoBindSummary.unmatchedElements, 1);
    assert.equal(compiled.autoBindSummary.needsReview.elements[0].contractId, 'pos-login-nonexistent-widget');

    // ZERO old TODO stubs in steps file
    assert.doesNotMatch(stepsContent, /TODO: Implement step/);

    // Matched steps are executable WDIO code
    assert.match(stepsContent, /await posLoginScreen\.open\(\);/);
    assert.match(stepsContent, /await posLoginScreen\.fillPosLoginEmailInput\('cashier@example\.test'\);/);
    assert.match(stepsContent, /await posLoginScreen\.clickPosLoginSubmitBtn\(\);/);
    assert.match(stepsContent, /toHaveUrl\(expect\.stringContaining\('\/dashboard'\)\)/);

    // Unmatched business assertion explicitly returns 'pending' (never false-positive PASS)
    assert.match(stepsContent, /return 'pending';/);
    assert.equal(compiled.autoBindSummary.implementedSteps, 4);
    assert.equal(compiled.autoBindSummary.pendingReviewSteps, 1);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

console.log('\n🎉 All v3.1 candidate gate & tag rule unit tests passed!');
