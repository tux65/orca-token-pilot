import { createHash } from 'node:crypto';

const SEVERITY_WEIGHTS = {
  critical: 4,
  high: 2.5,
  medium: 1,
  low: 0.25,
};

const SEVERITY_BADGES = {
  critical: '🔴 Critical',
  high: '🟠 High',
  medium: '🟡 Medium',
  low: '🔵 Low',
};

const RISK_BADGES = {
  Low: '🟢',
  Medium: '🟡',
  High: '🟠',
  Critical: '🔴',
};

export function parseEnvFile(content) {
  const vars = {};
  for (const rawLine of String(content ?? '').split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('export ')) line = line.slice('export '.length).trim();
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    }
    if (key) vars[key] = value;
  }
  return vars;
}

export function resolveRange({ baseSha, headSha, lastSha, isAncestor }) {
  if (!lastSha) {
    return { skip: false, reviewType: 'full', diffBase: baseSha };
  }
  if (lastSha === headSha) {
    return { skip: true, reviewType: 'incremental', diffBase: headSha };
  }
  if (isAncestor) {
    return { skip: false, reviewType: 'incremental', diffBase: lastSha };
  }
  return { skip: false, reviewType: 'full', diffBase: baseSha };
}

export function parseUnifiedDiffHunks(diffText) {
  const fileLines = new Map();
  let currentPath = null;
  let newLine = null;

  for (const line of String(diffText ?? '').split(/\r?\n/)) {
    if (line.startsWith('diff --git ')) {
      currentPath = null;
      newLine = null;
      continue;
    }
    if (line.startsWith('+++ ')) {
      const target = line.slice(4).trim();
      if (target === '/dev/null') {
        currentPath = null;
      } else {
        currentPath = target.startsWith('b/') ? target.slice(2) : target;
        if (!fileLines.has(currentPath)) {
          fileLines.set(currentPath, new Set());
        }
      }
      newLine = null;
      continue;
    }
    const hunkMatch = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunkMatch && currentPath) {
      newLine = Number.parseInt(hunkMatch[1], 10);
      continue;
    }
    if (!currentPath || newLine === null) continue;
    if (line.startsWith('+') && !line.startsWith('+++')) {
      fileLines.get(currentPath).add(newLine);
      newLine += 1;
    } else if (line.startsWith(' ')) {
      fileLines.get(currentPath).add(newLine);
      newLine += 1;
    }
    // '-' lines and '\ No newline at end of file' do not advance RIGHT-side line counter.
  }

  return fileLines;
}

export function computeRiskScore(findings) {
  let total = 0;
  for (const finding of findings ?? []) {
    const sev = String(finding?.severity ?? 'low').toLowerCase();
    total += SEVERITY_WEIGHTS[sev] ?? 0;
  }
  const score = Math.round(Math.min(10, total) * 10) / 10;
  let label = 'Low';
  if (score >= 8.5) label = 'Critical';
  else if (score >= 6) label = 'High';
  else if (score >= 3) label = 'Medium';
  return { score, label };
}

function extractJsonObject(text) {
  const source = String(text ?? '').trim();
  if (!source) throw new Error('Gemini output did not contain valid JSON.');

  const fenceMatch = source.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidates = [];
  if (fenceMatch) candidates.push(fenceMatch[1].trim());
  candidates.push(source);

  const firstBrace = source.indexOf('{');
  const lastBrace = source.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    candidates.push(source.slice(firstBrace, lastBrace + 1));
  }

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed;
      }
    } catch {
      // Try next candidate
    }
  }
  throw new Error('Could not parse valid JSON object from Gemini output.');
}

function normalizeSeverity(value) {
  const sev = String(value ?? 'low').trim().toLowerCase();
  return Object.hasOwn(SEVERITY_WEIGHTS, sev) ? sev : 'low';
}

function toLineNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isInteger(num) && num > 0 ? num : null;
}

function normalizeNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function extractReviewPayload(rawCliStdout) {
  const wrapper = extractJsonObject(rawCliStdout);
  const rawStats = wrapper.stats ?? wrapper.usage ?? {};
  const stats = {
    promptTokens: normalizeNumber(rawStats.promptTokens ?? rawStats.input_tokens),
    completionTokens: normalizeNumber(rawStats.completionTokens ?? rawStats.output_tokens),
    totalTokens: normalizeNumber(rawStats.totalTokens ?? rawStats.total_tokens),
    apiLatencyMs: normalizeNumber(rawStats.apiLatencyMs ?? wrapper.duration_ms),
  };

  let inner = wrapper;
  const candidateInner = wrapper.structured_output ?? wrapper.response ?? wrapper.result;
  if (typeof candidateInner === 'string') {
    inner = extractJsonObject(candidateInner);
  } else if (candidateInner && typeof candidateInner === 'object') {
    inner = candidateInner;
  }

  if (typeof inner.summary !== 'string' && !Array.isArray(inner.findings)) {
    throw new Error('Review JSON is missing expected summary/findings fields.');
  }

  const findings = Array.isArray(inner.findings)
    ? inner.findings
        .filter((f) => f && typeof f === 'object' && typeof f.path === 'string')
        .map((f) => {
          const startLine = toLineNumber(f.start_line ?? f.line);
          const endLine = toLineNumber(f.end_line) ?? startLine;
          return {
            path: f.path,
            startLine,
            endLine,
            category: typeof f.category === 'string' && f.category.trim() ? f.category.trim().toLowerCase() : 'other',
            severity: normalizeSeverity(f.severity),
            body: String(f.content ?? f.body ?? '').trim(),
          };
        })
        .filter((f) => f.body.length > 0)
    : [];

  return {
    summary: typeof inner.summary === 'string' ? inner.summary.trim() : 'Pr Dog review completed.',
    riskRationale: typeof inner.risk_rationale === 'string' ? inner.risk_rationale.trim() : '',
    behaviorChanges: Array.isArray(inner.behavior_changes)
      ? inner.behavior_changes.map((x) => String(x).trim()).filter(Boolean)
      : [],
    findings,
    stats,
  };
}

function normalizeBodyForKey(text) {
  return String(text ?? '')
    .replace(/<!--\s*ai-review-fp:[0-9a-f]+\s*-->/gi, '')
    .replace(/^\*\*\[[a-z]+\]\*\*\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export function fingerprintFinding(finding) {
  const key = [
    finding.path ?? '',
    finding.startLine ?? finding.line ?? '',
    normalizeSeverity(finding.severity),
    normalizeBodyForKey(finding.body),
  ].join('|');
  return createHash('sha256').update(key).digest('hex').slice(0, 16);
}

export function partitionFindings(findings, diffLines) {
  const inline = [];
  const summaryOnly = [];

  for (const finding of findings ?? []) {
    const fingerprint = fingerprintFinding(finding);
    const validLines = diffLines.get(finding.path);
    const candidateLine = toLineNumber(finding.startLine ?? finding.line);
    if (candidateLine !== null && validLines && validLines.has(candidateLine)) {
      inline.push({ ...finding, line: candidateLine, fingerprint });
    } else {
      summaryOnly.push({ ...finding, fingerprint });
    }
  }

  return { inline, summaryOnly };
}

export function dedupeInlineFindings(inlineFindings, existingComments) {
  const existingFps = new Set();
  const existingKeys = new Set();

  for (const comment of existingComments ?? []) {
    const body = String(comment?.body ?? '');
    const fpMatch = body.match(/<!--\s*ai-review-fp:([0-9a-f]+)\s*-->/i);
    if (fpMatch) existingFps.add(fpMatch[1].toLowerCase());
    const line = toLineNumber(comment?.line ?? comment?.original_line);
    if (comment?.path && line !== null) {
      existingKeys.add(`${comment.path}|${line}|${normalizeBodyForKey(body)}`);
    }
  }

  return (inlineFindings ?? []).filter((finding) => {
    const fp = finding.fingerprint ?? fingerprintFinding(finding);
    if (existingFps.has(fp.toLowerCase())) return false;
    const key = `${finding.path}|${finding.line}|${normalizeBodyForKey(finding.body)}`;
    return !existingKeys.has(key);
  });
}

function escapeTableCell(text) {
  return String(text ?? '')
    .replaceAll('|', '\\|')
    .replace(/\r?\n+/g, ' ')
    .trim();
}

function formatLocation(repo, headSha, finding) {
  const line = toLineNumber(finding.line ?? finding.startLine);
  const label = line ? `${finding.path}:${line}` : finding.path;
  if (!repo || !headSha) return `\`${label}\``;
  const encodedPath = finding.path.split('/').map(encodeURIComponent).join('/');
  const anchor = line ? `#L${line}` : '';
  return `[\`${label}\`](https://github.com/${repo}/blob/${headSha}/${encodedPath}${anchor})`;
}

function replaceLiteral(template, token, value) {
  return template.replaceAll(token, () => String(value ?? ''));
}

export function renderPrSummary(template, data) {
  const severityOrder = { critical: 0, high: 1, medium: 2, low: 3 };
  const rows = [
    ...(data.inline ?? []).map((f) => ({ ...f, placement: 'inline' })),
    ...(data.summaryOnly ?? []).map((f) => ({ ...f, placement: 'summary' })),
  ].sort((a, b) => (severityOrder[a.severity] ?? 9) - (severityOrder[b.severity] ?? 9));

  const findingsSection =
    rows.length === 0
      ? 'No actionable issues found.'
      : rows
          .map((f) => {
            const badge = SEVERITY_BADGES[f.severity] ?? f.severity;
            const loc = formatLocation(data.repo, data.headSha, f);
            return `- ${badge} · ${loc} — ${escapeTableCell(f.body)}`;
          })
          .join('\n');

  const riskRationaleBlock = data.riskRationale
    ? `\n**Risk rationale:** ${data.riskRationale}\n`
    : '';

  const behaviorChangesSection =
    Array.isArray(data.behaviorChanges) && data.behaviorChanges.length > 0
      ? [
          '### Behavior Changes',
          ...data.behaviorChanges.map((item) => `- ${item}`),
        ].join('\n')
      : '';

  const totalFiles = data.totalFiles ?? 0;
  const reviewedFiles = data.reviewedFiles ?? 0;
  const coveragePct = totalFiles > 0 ? Math.round((reviewedFiles / totalFiles) * 100) : 100;
  const coverageSummary = `${reviewedFiles}/${totalFiles} (${coveragePct}%)`;

  const skipped = Array.isArray(data.skippedFiles) ? data.skippedFiles : [];
  const skippedFilesBlock =
    skipped.length > 0
      ? [
          '',
          '**Excluded / Skipped files:**',
          ...skipped.map((f) => `- \`${f.path}\` — ${f.reason}`),
        ].join('\n')
      : '';

  const riskBadge = RISK_BADGES[data.riskLabel] ?? '⚪';
  const riskScoreNum = Number(data.riskScore ?? 0);
  const riskGaugeInt = Math.max(0, Math.min(10, Math.round(Number.isFinite(riskScoreNum) ? riskScoreNum : 0)));

  let out = String(template);
  const replacements = {
    '{{REPO}}': data.repo ?? '',
    '{{RISK_BADGE}}': riskBadge,
    '{{RISK_SCORE}}': String(data.riskScore ?? 0),
    '{{RISK_GAUGE_INT}}': String(riskGaugeInt),
    '{{RISK_LABEL}}': data.riskLabel ?? 'Low',
    '{{SUMMARY}}': data.summary ?? '',
    '{{RISK_RATIONALE_BLOCK}}': riskRationaleBlock,
    '{{FINDINGS_SECTION}}': findingsSection,
    '{{BEHAVIOR_CHANGES_SECTION}}': behaviorChangesSection,
    '{{REVIEW_TYPE}}': data.reviewType ?? 'full',
    '{{DIFF_RANGE}}': data.diffRange ?? '',
    '{{HEAD_SHA}}': data.headSha ?? '',
    '{{COVERAGE_SUMMARY}}': coverageSummary,
    '{{SKIPPED_FILES_BLOCK}}': skippedFilesBlock,
    '{{DURATION_SECONDS}}': String(data.durationSeconds ?? 0),
  };

  for (const [token, val] of Object.entries(replacements)) {
    out = replaceLiteral(out, token, val);
  }
  return out;
}

export function renderJobSummary(data) {
  const stats = data.stats ?? {};
  const tokenText =
    stats.totalTokens !== null && stats.totalTokens !== undefined
      ? `${stats.totalTokens} (prompt: ${stats.promptTokens ?? 'n/a'}, completion: ${stats.completionTokens ?? 'n/a'})`
      : 'n/a';
  const totalFiles = data.totalFiles ?? 0;
  const reviewedFiles = data.reviewedFiles ?? 0;
  const coveragePct = totalFiles > 0 ? Math.round((reviewedFiles / totalFiles) * 100) : 100;

  return [
    '## Pr Dog Dashboard',
    '',
    '| Metric | Value |',
    '| :--- | :--- |',
    `| **Repository** | \`${data.repo}\` |`,
    `| **Pull Request** | #${data.prNumber} |`,
    `| **Risk Score** | ${data.riskScore}/10 (${data.riskLabel}) |`,
    `| **Review Type** | \`${data.reviewType}\` |`,
    `| **Reviewed Commit SHA** | \`${data.headSha}\` |`,
    `| **File Coverage** | ${reviewedFiles}/${totalFiles} (${coveragePct}%) |`,
    `| **Model** | \`${data.model || 'n/a'}\` |`,
    `| **Thinking Level** | \`${data.thinkingLevel || 'n/a'}\` |`,
    `| **Tokens** | ${tokenText} |`,
    `| **Duration** | ${data.durationSeconds ?? 0}s |`,
    `| **Findings** | ${(data.inlineCount ?? 0) + (data.summaryOnlyCount ?? 0)} total (${data.inlineCount ?? 0} inline / ${data.summaryOnlyCount ?? 0} summary, ${data.newCommentsCount ?? 0} new) |`,
    '',
    '### Summary',
    data.summary ?? '',
    '',
  ].join('\n');
}
