#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  computeRiskScore,
  dedupeInlineFindings,
  extractReviewPayload,
  parseEnvFile,
  parseUnifiedDiffHunks,
  partitionFindings,
  renderJobSummary,
  renderPrSummary,
  resolveRange,
} from './ai-review-lib.mjs';

function requireEnv(name) {
  const val = process.env[name];
  if (!val) throw new Error(`Missing required environment variable: ${name}`);
  return val;
}

function runCmd(cmd, args, options = {}) {
  const result = spawnSync(cmd, args, {
    encoding: 'utf8',
    maxBuffer: 25 * 1024 * 1024,
    ...options,
  });
  return result;
}

function runOrThrow(cmd, args, options = {}) {
  const result = runCmd(cmd, args, options);
  if (result.error) {
    if (result.error.code === 'ENOENT') {
      throw new Error(`Required executable not found: "${cmd}". Check PATH or runner configuration.`);
    }
    throw result.error;
  }
  if (result.status !== 0) {
    const stderr = (result.stderr ?? '').trim();
    throw new Error(`${cmd} exited with status ${result.status}${stderr ? `: ${stderr}` : ''}`);
  }
  return result.stdout ?? '';
}

function ghPaginatedList(endpoint) {
  const raw = runOrThrow('gh', ['api', '--paginate', '--slurp', endpoint]);
  const pages = JSON.parse(raw);
  return Array.isArray(pages) ? pages.flat() : [];
}

function ghJsonRequest(method, endpoint, payload) {
  runOrThrow('gh', ['api', endpoint, '--method', method, '--input', '-'], {
    input: JSON.stringify(payload),
  });
}

function loadLocalConfig() {
  const envPath = join(homedir(), '.config', 'ai-code-review.env');
  if (!existsSync(envPath)) return {};
  return parseEnvFile(readFileSync(envPath, 'utf8'));
}

function getPrMetadata(repo, prNumber) {
  const raw = runOrThrow('gh', [
    'pr',
    'view',
    prNumber,
    '--repo',
    repo,
    '--json',
    'baseRefOid,headRefOid',
  ]);
  return JSON.parse(raw);
}

function sleepMs(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

const MAX_INLINE_DIFF_CHARS = 120_000;

function appendPrivateMetrics(record) {
  try {
    const metricsPath = join(homedir(), '.local', 'state', 'pr-dog', 'metrics.jsonl');
    mkdirSync(dirname(metricsPath), { recursive: true, mode: 0o700 });
    appendFileSync(metricsPath, `${JSON.stringify(record)}\n`, { mode: 0o600 });
    chmodSync(metricsPath, 0o600);
  } catch (err) {
    console.warn(`Could not write local metrics file: ${err.message}`);
  }
}

function buildPrompt({ diffBase, headSha, reviewType, preview, ruleGroups, diffText }) {
  const filesSummary = (preview.reviewable_files ?? [])
    .map((f) => `- ${f.path} (${f.status}, +${f.insertions}/-${f.deletions})`)
    .join('\n');

  const rulesText = (ruleGroups ?? [])
    .map((g) => `### Rule Group ${g.group_id}: ${(g.files ?? []).join(', ')}\n${g.rule ?? ''}`)
    .join('\n\n');

  const rawDiff = String(diffText ?? '');
  const isTruncated = rawDiff.length > MAX_INLINE_DIFF_CHARS;
  const embeddedDiff = isTruncated ? rawDiff.slice(0, MAX_INLINE_DIFF_CHARS) : rawDiff;

  return [
    `Review git diff range ${diffBase}..${headSha} (review type: ${reviewType}) using the open-code-review-delegate criteria.`,
    isTruncated
      ? 'The unified diff below was truncated due to size. Inspect remaining changed files directly with git --no-pager diff --no-ext-diff --no-textconv --no-color only if needed.'
      : 'The full unified diff is provided below. Do not re-run git diff unless you need surrounding file context.',
    'Do not modify files. Focus on bugs, security issues, data loss risks, performance concerns, and concrete behavior changes.',
    'Discard likely false positives and trivial style nits.',
    '',
    '## Reviewable Files (from ocr delegate preview)',
    filesSummary,
    '',
    '## Resolved Review Rules (from ocr delegate rule)',
    rulesText || '(no rule groups returned)',
    '',
    '## Unified Diff',
    '```diff',
    embeddedDiff,
    '```',
    '',
    '## Output Format',
    'Return ONLY valid JSON matching this schema:',
    '{',
    '  "summary": "Brief overall review summary",',
    '  "risk_rationale": "One-sentence explanation of the risk level",',
    '  "behavior_changes": ["Concrete before/after caller or user behavior change, if any"],',
    '  "findings": [',
    '    {',
    '      "path": "relative/file/path",',
    '      "start_line": 123,',
    '      "end_line": 123,',
    '      "category": "bug|security|performance|maintainability|test|style|documentation|other",',
    '      "severity": "critical|high|medium|low",',
    '      "content": "Actionable review comment"',
    '    }',
    '  ]',
    '}',
  ].join('\n');
}

const REVIEW_JSON_SCHEMA = JSON.stringify({
  type: 'object',
  required: ['summary', 'findings'],
  properties: {
    summary: { type: 'string' },
    risk_rationale: { type: 'string' },
    behavior_changes: { type: 'array', items: { type: 'string' } },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        required: ['path', 'category', 'severity', 'content'],
        properties: {
          path: { type: 'string' },
          start_line: { type: ['integer', 'null'] },
          end_line: { type: ['integer', 'null'] },
          category: {
            type: 'string',
            enum: ['bug', 'security', 'performance', 'maintainability', 'test', 'style', 'documentation', 'other'],
          },
          severity: { type: 'string', enum: ['critical', 'high', 'medium', 'low'] },
          content: { type: 'string' },
        },
      },
    },
  },
});

function runReviewerWithRetry({ reviewBin, model, effort, mode, skipPermissions, useSandbox, prompt, cwd, maxRetries, timeoutSeconds }) {
  const args = [];
  if (model) args.push('--model', model);
  if (effort) args.push('--effort', effort);
  if (mode) args.push('--mode', mode);
  if (useSandbox) args.push('--sandbox');
  if (skipPermissions) args.push('--dangerously-skip-permissions');
  args.push('--output-format', 'json');
  args.push('--json-schema', REVIEW_JSON_SCHEMA);
  args.push('--print-timeout', `${timeoutSeconds}s`);
  args.push('-p', prompt);

  let lastError = null;
  for (let attempt = 1; attempt <= maxRetries + 1; attempt += 1) {
    console.log(`Running AI review via ${reviewBin} (attempt ${attempt}/${maxRetries + 1})...`);
    const result = runCmd(reviewBin, args, {
      cwd,
      timeout: (timeoutSeconds + 30) * 1000,
    });

    if (result.error) {
      if (result.error.code === 'ENOENT') {
        throw new Error(
          `Reviewer CLI executable not found: "${reviewBin}". Set REVIEW_BIN in ~/.config/ai-code-review.env or add agy to runner PATH.`,
        );
      }
      lastError = result.error;
      console.warn(`Attempt ${attempt} failed: ${result.error.message}`);
    } else if (result.status !== 0) {
      lastError = new Error(`${reviewBin} exited with status ${result.status}: ${(result.stderr ?? '').trim()}`);
      console.warn(`Attempt ${attempt} failed: ${lastError.message}`);
    } else {
      try {
        return extractReviewPayload(result.stdout ?? '');
      } catch (err) {
        lastError = err;
        console.warn(`Attempt ${attempt} produced invalid JSON: ${err.message}`);
      }
    }

    if (attempt <= maxRetries) {
      sleepMs(attempt * 5000);
    }
  }

  throw new Error(`Review failed after ${maxRetries + 1} attempts: ${lastError?.message ?? 'unknown error'}`);
}

function upsertSummaryComment(repo, prNumber, existingSummaryId, body) {
  if (existingSummaryId) {
    ghJsonRequest('PATCH', `repos/${repo}/issues/comments/${existingSummaryId}`, { body });
  } else {
    ghJsonRequest('POST', `repos/${repo}/issues/${prNumber}/comments`, { body });
  }
}

function main() {
  const prNumber = requireEnv('PR_NUMBER');
  const repo = requireEnv('GITHUB_REPOSITORY');
  const prWorkspace = process.env.PR_WORKSPACE || '.';
  const templateFile = process.env.TEMPLATE_FILE || '.github/templates/pr-review-summary.md';
  const summaryPath = process.env.GITHUB_STEP_SUMMARY || '';

  const localCfg = loadLocalConfig();
  const reviewBin = localCfg.REVIEW_BIN || localCfg.GEMINI_BIN || process.env.REVIEW_BIN || 'agy';
  const geminiModel = localCfg.GEMINI_MODEL || process.env.GEMINI_MODEL || '';
  const effort = localCfg.GEMINI_THINKING_LEVEL || localCfg.AGY_EFFORT || process.env.GEMINI_THINKING_LEVEL || '';
  const geminiThinkingLabel = effort || 'default';
  const mode = localCfg.AGY_MODE || process.env.AGY_MODE || '';
  const useSandbox = (localCfg.AGY_SANDBOX ?? process.env.AGY_SANDBOX ?? 'true') !== 'false';
  const skipPermissions = (localCfg.AGY_SKIP_PERMISSIONS ?? process.env.AGY_SKIP_PERMISSIONS ?? 'false') === 'true';
  const maxRetries = Number.parseInt(localCfg.MAX_RETRIES || process.env.MAX_RETRIES || '2', 10);
  const timeoutSeconds = Number.parseInt(
    localCfg.ATTEMPT_TIMEOUT_SECONDS || process.env.ATTEMPT_TIMEOUT_SECONDS || '300',
    10,
  );

  const template = readFileSync(templateFile, 'utf8');
  const { baseRefOid: baseSha, headRefOid: headSha } = getPrMetadata(repo, prNumber);

  // Locate last reviewed SHA and existing summary comment ID
  const issueComments = ghPaginatedList(`repos/${repo}/issues/${prNumber}/comments`);
  let lastSha = '';
  let existingSummaryId = null;
  for (const comment of issueComments) {
    const body = String(comment?.body ?? '');
    const match = body.match(/<!--\s*ai-review-state:sha=([0-9a-f]+)\s*-->/i);
    if (match) {
      lastSha = match[1];
      existingSummaryId = comment.id;
    }
  }

  let isAncestor = false;
  if (lastSha && lastSha !== headSha) {
    const existsRes = runCmd('git', ['-C', prWorkspace, 'cat-file', '-e', `${lastSha}^{commit}`]);
    if (existsRes.status === 0) {
      const ancRes = runCmd('git', ['-C', prWorkspace, 'merge-base', '--is-ancestor', lastSha, headSha]);
      isAncestor = ancRes.status === 0;
    }
  }

  const range = resolveRange({ baseSha, headSha, lastSha, isAncestor });
  if (range.skip) {
    console.log(`Commit ${headSha} was already reviewed. Skipping.`);
    return;
  }

  const { reviewType, diffBase } = range;
  const diffRange = `${diffBase.slice(0, 7)}..${headSha.slice(0, 7)}`;
  console.log(`Resolved review range: type=${reviewType}, diff=${diffBase}..${headSha}`);

  const previewRaw = runOrThrow('ocr', [
    'delegate',
    'preview',
    '--format',
    'json',
    '--repo',
    prWorkspace,
    '--from',
    diffBase,
    '--to',
    headSha,
  ]);
  const preview = JSON.parse(previewRaw);
  const reviewableFiles = Array.isArray(preview.reviewable_files) ? preview.reviewable_files : [];
  const excludedFiles = Array.isArray(preview.excluded_files)
    ? preview.excluded_files.map((f) => ({ path: f.path, reason: f.exclude_reason || 'excluded' }))
    : [];
  const totalFiles = Number(preview.total_files ?? reviewableFiles.length + excludedFiles.length);

  const startMs = Date.now();
  if (reviewableFiles.length === 0) {
    const summaryData = {
      repo,
      prNumber,
      headSha,
      reviewType,
      diffRange,
      summary: 'No reviewable source files changed in this commit range.',
      riskScore: 0,
      riskLabel: 'Low',
      riskRationale: '',
      inline: [],
      summaryOnly: [],
      behaviorChanges: [],
      totalFiles,
      reviewedFiles: 0,
      skippedFiles: excludedFiles,
      durationSeconds: 0,
    };
    upsertSummaryComment(repo, prNumber, existingSummaryId, renderPrSummary(template, summaryData));
    if (summaryPath) {
      appendFileSync(
        summaryPath,
        renderJobSummary({
          ...summaryData,
          inlineCount: 0,
          summaryOnlyCount: 0,
          newCommentsCount: 0,
          model: geminiModel || 'default',
          thinkingLevel: geminiThinkingLabel,
          stats: {},
        }),
      );
    }
    console.log(`No reviewable files for ${headSha}. Summary state updated.`);
    return;
  }

  const ruleRaw = runOrThrow('ocr', [
    'delegate',
    'rule',
    '--format',
    'json',
    '--repo',
    prWorkspace,
    '--from',
    diffBase,
    '--to',
    headSha,
    ...reviewableFiles.map((f) => f.path),
  ]);
  const ruleJson = JSON.parse(ruleRaw);
  const ruleGroups = Array.isArray(ruleJson.groups) ? ruleJson.groups : [];

  const diffText = runOrThrow('git', [
    '-C',
    prWorkspace,
    '--no-pager',
    'diff',
    '--no-ext-diff',
    '--no-textconv',
    '--no-color',
    '-U3',
    `${diffBase}..${headSha}`,
  ]);

  const prompt = buildPrompt({ diffBase, headSha, reviewType, preview, ruleGroups, diffText });
  const review = runReviewerWithRetry({
    reviewBin,
    model: geminiModel,
    effort,
    mode,
    skipPermissions,
    useSandbox,
    prompt,
    cwd: prWorkspace,
    maxRetries: Number.isFinite(maxRetries) ? maxRetries : 2,
    timeoutSeconds: Number.isFinite(timeoutSeconds) ? timeoutSeconds : 300,
  });
  const durationSeconds = Math.round((Date.now() - startMs) / 1000);

  // Verify PR head SHA is still current before publishing
  const latestHeadSha = getPrMetadata(repo, prNumber).headRefOid;
  if (latestHeadSha !== headSha) {
    console.log(`PR head SHA changed from ${headSha} to ${latestHeadSha}. Skipping stale publish.`);
    return;
  }

  // Validate finding line numbers against real unified diff hunks
  const diffLines = parseUnifiedDiffHunks(diffText);
  const { inline, summaryOnly } = partitionFindings(review.findings, diffLines);
  const { score: riskScore, label: riskLabel } = computeRiskScore([...inline, ...summaryOnly]);

  const existingReviewComments = ghPaginatedList(`repos/${repo}/pulls/${prNumber}/comments`);
  const newInline = dedupeInlineFindings(inline, existingReviewComments);

  if (newInline.length > 0) {
    ghJsonRequest('POST', `repos/${repo}/pulls/${prNumber}/reviews`, {
      commit_id: headSha,
      event: 'COMMENT',
      body: `Pr Dog (${reviewType}) — Risk: ${riskScore}/10 (${riskLabel}), ${newInline.length} new inline finding(s).`,
      comments: newInline.map((f) => ({
        path: f.path,
        line: f.line,
        side: 'RIGHT',
        body: `**[${f.severity.toUpperCase()}]** (${f.category}) ${f.body}\n\n<!-- ai-review-fp:${f.fingerprint} -->`,
      })),
    });
  }

  const prBody = renderPrSummary(template, {
    repo,
    headSha,
    reviewType,
    diffRange,
    summary: review.summary,
    riskScore,
    riskLabel,
    riskRationale: review.riskRationale,
    inline,
    summaryOnly,
    behaviorChanges: review.behaviorChanges,
    totalFiles,
    reviewedFiles: reviewableFiles.length,
    skippedFiles: excludedFiles,
    durationSeconds,
  });
  upsertSummaryComment(repo, prNumber, existingSummaryId, prBody);

  appendPrivateMetrics({
    ts: new Date().toISOString(),
    repo,
    pr: Number.parseInt(prNumber, 10),
    sha: headSha,
    reviewType,
    riskScore,
    riskLabel,
    model: geminiModel || 'default',
    effort: geminiThinkingLabel,
    promptTokens: review.stats?.promptTokens ?? null,
    completionTokens: review.stats?.completionTokens ?? null,
    totalTokens: review.stats?.totalTokens ?? null,
    durationSeconds,
    inlineCount: inline.length,
    summaryOnlyCount: summaryOnly.length,
    newCommentsCount: newInline.length,
  });

  if (summaryPath) {
    appendFileSync(
      summaryPath,
      renderJobSummary({
        repo,
        prNumber,
        reviewType,
        headSha,
        riskScore,
        riskLabel,
        totalFiles,
        reviewedFiles: reviewableFiles.length,
        durationSeconds,
        inlineCount: inline.length,
        summaryOnlyCount: summaryOnly.length,
        newCommentsCount: newInline.length,
        summary: review.summary,
      }),
    );
  }

  console.log(
    `Published review for ${headSha}: risk=${riskScore}/10 (${riskLabel}), inline=${inline.length} (${newInline.length} new), summaryOnly=${summaryOnly.length}, duration=${durationSeconds}s.`,
  );
}

main();
