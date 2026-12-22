import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseEnvFile,
  resolveRange,
  parseUnifiedDiffHunks,
  computeRiskScore,
  extractReviewPayload,
  fingerprintFinding,
  partitionFindings,
  dedupeInlineFindings,
  renderPrSummary,
  renderJobSummary,
} from './ai-review-lib.mjs';

test('parseEnvFile ignores comments/blanks, strips quotes, preserves = in values', () => {
  const input = [
    '# comment',
    '',
    'GEMINI_MODEL="gemini-2.5-pro"',
    "GEMINI_THINKING_LEVEL='high'",
    'CUSTOM_FLAG=foo=bar=baz',
    '  export MAX_RETRIES=3',
  ].join('\n');

  assert.deepEqual(parseEnvFile(input), {
    GEMINI_MODEL: 'gemini-2.5-pro',
    GEMINI_THINKING_LEVEL: 'high',
    CUSTOM_FLAG: 'foo=bar=baz',
    MAX_RETRIES: '3',
  });
});

test('resolveRange handles first review, unchanged head, incremental, and rebase fallback', () => {
  assert.deepEqual(
    resolveRange({ baseSha: 'base1', headSha: 'head1', lastSha: '', isAncestor: false }),
    { skip: false, reviewType: 'full', diffBase: 'base1' },
  );
  assert.deepEqual(
    resolveRange({ baseSha: 'base1', headSha: 'head1', lastSha: 'head1', isAncestor: true }),
    { skip: true, reviewType: 'incremental', diffBase: 'head1' },
  );
  assert.deepEqual(
    resolveRange({ baseSha: 'base1', headSha: 'head2', lastSha: 'head1', isAncestor: true }),
    { skip: false, reviewType: 'incremental', diffBase: 'head1' },
  );
  assert.deepEqual(
    resolveRange({ baseSha: 'base1', headSha: 'head2', lastSha: 'oldsha', isAncestor: false }),
    { skip: false, reviewType: 'full', diffBase: 'base1' },
  );
});

test('parseUnifiedDiffHunks parses RIGHT-side lines and ignores deleted files and removed lines', () => {
  const diff = [
    'diff --git a/src/a.ts b/src/a.ts',
    '--- a/src/a.ts',
    '+++ b/src/a.ts',
    '@@ -10,3 +10,4 @@ function demo() {',
    ' const keep = 1;',
    '-const old = 2;',
    '+const next = 2;',
    '+const extra = 3;',
    ' return keep;',
    'diff --git a/src/deleted.ts b/src/deleted.ts',
    '--- a/src/deleted.ts',
    '+++ /dev/null',
    '@@ -1,2 +0,0 @@',
    '-gone1;',
    '-gone2;',
    'diff --git a/src/new file.ts b/src/new file.ts',
    '--- /dev/null',
    '+++ b/src/new file.ts',
    '@@ -0,0 +1,2 @@',
    '+export const x = 1;',
    '+export const y = 2;',
  ].join('\n');

  const hunks = parseUnifiedDiffHunks(diff);
  assert.deepEqual([...hunks.get('src/a.ts')], [10, 11, 12, 13]);
  assert.equal(hunks.has('src/deleted.ts'), false);
  assert.deepEqual([...hunks.get('src/new file.ts')], [1, 2]);
});

test('computeRiskScore calculates deterministic capped score and label', () => {
  assert.deepEqual(computeRiskScore([]), { score: 0, label: 'Low' });
  assert.deepEqual(computeRiskScore([{ severity: 'medium' }]), { score: 1, label: 'Low' });
  assert.deepEqual(
    computeRiskScore([{ severity: 'critical' }, { severity: 'high' }]),
    { score: 6.5, label: 'High' },
  );
  assert.deepEqual(
    computeRiskScore([{ severity: 'medium' }, { severity: 'medium' }, { severity: 'medium' }]),
    { score: 3, label: 'Medium' },
  );
  assert.deepEqual(
    computeRiskScore([
      { severity: 'critical' },
      { severity: 'critical' },
      { severity: 'critical' },
    ]),
    { score: 10, label: 'Critical' },
  );
});

test('extractReviewPayload parses wrapped Gemini JSON with nested fenced JSON and stats', () => {
  const inner = {
    summary: 'Reviewed 2 files carefully.',
    risk_rationale: 'One high-severity null check gap.',
    behavior_changes: ['Missing config now throws instead of returning null.'],
    findings: [
      {
        path: 'src/a.ts',
        start_line: 11,
        end_line: 12,
        category: 'bug',
        severity: 'high',
        content: 'Guard against { empty: true } values.',
      },
      {
        path: 'src/b.ts',
        line: 5,
        severity: 'LOW',
        body: 'Prefer const.',
      },
    ],
  };
  const cliStdout = JSON.stringify({
    response: `Here is my review:\n\n\`\`\`json\n${JSON.stringify(inner, null, 2)}\n\`\`\`\n\nDone!`,
    stats: {
      promptTokens: 1200,
      completionTokens: 300,
      totalTokens: 1500,
      apiLatencyMs: 4200,
    },
  });

  const parsed = extractReviewPayload(cliStdout);
  assert.equal(parsed.summary, 'Reviewed 2 files carefully.');
  assert.equal(parsed.riskRationale, 'One high-severity null check gap.');
  assert.deepEqual(parsed.behaviorChanges, ['Missing config now throws instead of returning null.']);
  assert.equal(parsed.findings.length, 2);
  assert.equal(parsed.findings[0].startLine, 11);
  assert.equal(parsed.findings[0].body, 'Guard against { empty: true } values.');
  assert.equal(parsed.findings[1].severity, 'low');
  assert.equal(parsed.findings[1].startLine, 5);
  assert.deepEqual(parsed.stats, {
    promptTokens: 1200,
    completionTokens: 300,
    totalTokens: 1500,
    apiLatencyMs: 4200,
  });
});

test('extractReviewPayload throws clear error on malformed payload', () => {
  assert.throws(() => extractReviewPayload('not json at all'), /valid JSON/i);
  assert.throws(() => extractReviewPayload(JSON.stringify({ response: 'no object here' })), /JSON/i);
});

test('extractReviewPayload parses agy structured_output and usage fields', () => {
  const cliStdout = JSON.stringify({
    structured_output: {
      summary: 'Clean PR.',
      risk_rationale: 'No issues.',
      behavior_changes: [],
      findings: [],
    },
    usage: { input_tokens: 500, output_tokens: 120, total_tokens: 620 },
    duration_ms: 2100,
  });

  const parsed = extractReviewPayload(cliStdout);
  assert.equal(parsed.summary, 'Clean PR.');
  assert.deepEqual(parsed.findings, []);
  assert.deepEqual(parsed.stats, {
    promptTokens: 500,
    completionTokens: 120,
    totalTokens: 620,
    apiLatencyMs: 2100,
  });
});

test('partitionFindings separates in-hunk inline findings from out-of-hunk/null-line summary findings', () => {
  const diffLines = new Map([['src/a.ts', new Set([10, 11, 12])]]);
  const findings = [
    { path: 'src/a.ts', startLine: 11, endLine: 11, category: 'bug', severity: 'high', body: 'In hunk' },
    { path: 'src/a.ts', startLine: 99, endLine: 99, category: 'bug', severity: 'medium', body: 'Out of hunk' },
    { path: 'src/a.ts', startLine: null, endLine: null, category: 'other', severity: 'low', body: 'File level' },
    { path: 'src/missing.ts', startLine: 1, endLine: 1, category: 'security', severity: 'critical', body: 'Deleted file' },
  ];

  const { inline, summaryOnly } = partitionFindings(findings, diffLines);
  assert.equal(inline.length, 1);
  assert.equal(inline[0].line, 11);
  assert.match(inline[0].fingerprint, /^[0-9a-f]{16}$/);
  assert.equal(summaryOnly.length, 3);
  for (const item of summaryOnly) {
    assert.match(item.fingerprint, /^[0-9a-f]{16}$/);
  }
});

test('dedupeInlineFindings skips findings matching fingerprint marker or normalized path+line+body', () => {
  const f1 = { path: 'src/a.ts', startLine: 11, line: 11, endLine: 11, category: 'bug', severity: 'high', body: 'Check null' };
  const f2 = { path: 'src/a.ts', startLine: 12, line: 12, endLine: 12, category: 'bug', severity: 'medium', body: 'Avoid mutation' };
  const f3 = { path: 'src/a.ts', startLine: 13, line: 13, endLine: 13, category: 'security', severity: 'critical', body: 'Sanitize input' };
  const fp1 = fingerprintFinding(f1);
  const fp2 = fingerprintFinding(f2);
  const fp3 = fingerprintFinding(f3);

  const existing = [
    { path: 'src/a.ts', line: 11, body: `**[HIGH]** Check null\n\n<!-- ai-review-fp:${fp1} -->` },
    { path: 'src/a.ts', original_line: 12, body: '**[medium]**   avoid mutation' },
  ];

  const result = dedupeInlineFindings(
    [
      { ...f1, fingerprint: fp1 },
      { ...f2, fingerprint: fp2 },
      { ...f3, fingerprint: fp3 },
    ],
    existing,
  );
  assert.equal(result.length, 1);
  assert.equal(result[0].fingerprint, fp3);
});

test('renderPrSummary renders minimal Pr Dog template, preserves metacharacters, and omits bloat/model/effort/token', () => {
  const template = [
    '<p><img src="https://raw.githubusercontent.com/{{REPO}}/main/.github/assets/pr-dog-logo.png" alt="Pr Dog" height="44" align="absmiddle" /> &nbsp;<strong>Pr Dog</strong></p>',
    '<img src="https://raw.githubusercontent.com/{{REPO}}/main/.github/assets/risk-gauge-{{RISK_GAUGE_INT}}.svg" alt="Risk: {{RISK_SCORE}}/10 ({{RISK_LABEL}})" width="170" align="left" />',
    '{{SUMMARY}}',
    '<br clear="left" />',
    '{{FINDINGS_SECTION}}',
    '<!-- ai-review-state:sha={{HEAD_SHA}} -->',
  ].join('\n');

  const rendered = renderPrSummary(template, {
    repo: 'acme/repo',
    headSha: 'abc123def456',
    reviewType: 'incremental',
    diffRange: 'base00..abc123',
    summary: 'Uses $& and & | \\ `code` "quotes"',
    riskScore: 6.5,
    riskLabel: 'High',
    riskRationale: 'High severity bug found.',
    inline: [
      {
        path: 'src/a.ts',
        line: 11,
        severity: 'high',
        category: 'bug',
        body: 'Fix | pipe & $& check',
      },
    ],
    summaryOnly: [],
    behaviorChanges: ['Should not appear in minimal template'],
    totalFiles: 3,
    reviewedFiles: 2,
    skippedFiles: [{ path: 'dist/app.js', reason: 'generated' }],
    durationSeconds: 18,
    // Extra fields that must NEVER leak into PR comment template:
    model: 'gemini-secret-alias',
    thinkingLevel: 'ULTRA_SECRET_EFFORT',
    stats: { promptTokens: 99999, completionTokens: 88888, totalTokens: 188887 },
  });

  assert.ok(rendered.includes('Pr Dog'));
  assert.ok(rendered.includes('https://raw.githubusercontent.com/acme/repo/main/.github/assets/pr-dog-logo.png'));
  assert.ok(rendered.includes('https://raw.githubusercontent.com/acme/repo/main/.github/assets/risk-gauge-7.svg'));
  assert.ok(rendered.includes('Uses $& and & | \\ `code` "quotes"'));
  assert.ok(rendered.includes('https://github.com/acme/repo/blob/abc123def456/src/a.ts#L11'));
  assert.ok(rendered.includes('- 🟠 High ·'));
  assert.ok(rendered.includes('Fix \\| pipe & $& check'));
  assert.ok(rendered.includes('<!-- ai-review-state:sha=abc123def456 -->'));
  assert.ok(!rendered.includes('<table'));
  assert.ok(!rendered.includes('Review Details'));
  assert.ok(!rendered.includes('Behavior Changes'));
  assert.ok(!rendered.includes('dist/app.js'));
  assert.ok(!rendered.includes('gemini-secret-alias'));
  assert.ok(!rendered.includes('ULTRA_SECRET_EFFORT'));
  assert.ok(!rendered.includes('188887'));
  assert.ok(!rendered.includes('99999'));
  assert.ok(!rendered.includes('token'));
});

test('renderJobSummary includes dashboard fields and omits model, effort, and token metrics', () => {
  const md = renderJobSummary({
    repo: 'acme/repo',
    prNumber: '42',
    reviewType: 'full',
    headSha: 'abc123',
    riskScore: 2.5,
    riskLabel: 'Low',
    totalFiles: 4,
    reviewedFiles: 4,
    durationSeconds: 22,
    inlineCount: 1,
    summaryOnlyCount: 0,
    newCommentsCount: 1,
    model: 'gemini-review-high',
    thinkingLevel: 'HIGH',
    stats: { promptTokens: 1200, completionTokens: 300, totalTokens: 1500, apiLatencyMs: 4200 },
    summary: 'Looks clean overall.',
  });

  assert.ok(md.includes('## Pr Dog Dashboard'));
  assert.ok(md.includes('acme/repo'));
  assert.ok(md.includes('#42'));
  assert.ok(md.includes('2.5/10'));
  assert.ok(!md.includes('gemini-review-high'));
  assert.ok(!md.includes('HIGH'));
  assert.ok(!md.includes('1500'));
  assert.ok(!md.includes('Model'));
  assert.ok(!md.includes('Thinking Level'));
  assert.ok(!md.includes('Tokens'));
});
