import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { verifyNpmSecurityPatches } from './npm-security-patches.mjs';

try {
  await verifyNpmSecurityPatches();
} catch (error) {
  console.error('Local npm security backports failed verification:');
  console.error(error.message);
  process.exit(1);
}

const allowlist = JSON.parse(
  readFileSync(new URL('./npm-audit-allowlist.json', import.meta.url), 'utf8'),
);
const lockfile = JSON.parse(
  readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'),
);
const npmCommand = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const audit = spawnSync(npmCommand, ['audit', '--json'], {
  encoding: 'utf8',
  maxBuffer: 32 * 1024 * 1024,
  shell: process.platform === 'win32',
});

if (audit.error || audit.status === null || audit.status > 1) {
  console.error('Could not run npm audit.');
  console.error(audit.error?.message ?? audit.stderr);
  process.exit(1);
}

let report;
try {
  report = JSON.parse(audit.stdout);
} catch {
  console.error('npm audit did not return valid JSON.');
  console.error(audit.stderr);
  process.exit(1);
}

if (!report.vulnerabilities || report.error) {
  console.error(
    'npm audit returned an error instead of a vulnerability report.',
  );
  console.error(JSON.stringify(report.error ?? report, null, 2));
  process.exit(1);
}

const severityRank = { low: 1, moderate: 2, high: 3, critical: 4 };
const findings = Object.entries(report.vulnerabilities);
const unknownSeverity = findings.filter(
  ([, vulnerability]) => !Object.hasOwn(severityRank, vulnerability.severity),
);
if (unknownSeverity.length > 0) {
  console.error('npm audit returned findings with an unknown severity:');
  for (const [packageName, vulnerability] of unknownSeverity) {
    console.error(`- ${packageName}: ${vulnerability.severity}`);
  }
  process.exit(1);
}

const highFindings = findings.filter(
  ([, vulnerability]) =>
    severityRank[vulnerability.severity] >= severityRank.high,
);
const acceptedAdvisories = new Set();
const rejectedFindings = [];

function traceHighAdvisories(packageName, seen = new Set()) {
  if (seen.has(packageName)) return { advisories: new Set(), unknown: [] };
  seen.add(packageName);

  const vulnerability = report.vulnerabilities[packageName];
  if (!vulnerability)
    return {
      advisories: new Set(),
      unknown: [`missing audit entry for ${packageName}`],
    };

  const advisories = new Set();
  const unknown = [];
  for (const via of vulnerability.via) {
    if (typeof via === 'string') {
      const dependency = report.vulnerabilities[via];
      if (!dependency) {
        unknown.push(`missing audit entry for ${via}`);
      } else if (severityRank[dependency.severity] >= severityRank.high) {
        const nested = traceHighAdvisories(via, new Set(seen));
        nested.advisories.forEach((advisory) => advisories.add(advisory));
        unknown.push(...nested.unknown);
      }
      continue;
    }

    if (severityRank[via.severity] < severityRank.high) continue;

    const exception = allowlist[via.url];
    const paths = vulnerability.nodes ?? [];
    const versions = paths.map((path) => lockfile.packages?.[path]?.version);
    const requiresBreakingFix =
      vulnerability.fixAvailable === false ||
      (exception?.requiresBreakingFix === true &&
        vulnerability.fixAvailable?.isSemVerMajor === true);
    const matchesException =
      exception &&
      via.name === exception.package &&
      via.severity === exception.severity &&
      via.range === exception.range &&
      requiresBreakingFix &&
      paths.length === 1 &&
      paths[0] === `node_modules/${exception.package}` &&
      versions[0] === exception.installedVersion;

    if (!matchesException) {
      unknown.push(
        `${packageName}: ${via.url ?? via.title ?? 'unidentified high-severity advisory'}`,
      );
      continue;
    }

    advisories.add(via.url);
    acceptedAdvisories.add(via.url);
  }

  return { advisories, unknown };
}

for (const [packageName] of highFindings) {
  const traced = traceHighAdvisories(packageName);
  if (traced.advisories.size === 0 && traced.unknown.length === 0) {
    traced.unknown.push(
      `could not trace ${packageName} to a high-severity advisory`,
    );
  }
  if (traced.unknown.length > 0 || traced.advisories.size === 0) {
    rejectedFindings.push({ packageName, reasons: traced.unknown });
  }
}

if (rejectedFindings.length > 0) {
  console.error(
    'npm audit found high or critical findings outside the exact-version allowlist:',
  );
  for (const finding of rejectedFindings) {
    console.error(`- ${finding.packageName}: ${finding.reasons.join('; ')}`);
  }
  process.exit(1);
}

if (acceptedAdvisories.size === 0) {
  console.log('npm audit found no high or critical vulnerabilities.');
} else {
  console.log(
    'npm audit high-severity check passed after regression checks for these patched package versions:',
  );
  for (const url of acceptedAdvisories) {
    const exception = allowlist[url];
    console.log(`- ${exception.package}@${exception.installedVersion}: ${url}`);
    console.log(`  ${exception.reason}`);
  }
}
