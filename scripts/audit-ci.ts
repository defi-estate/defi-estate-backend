/**
 * CI dependency gate: fails on any high or critical advisory reported by
 * `bun audit` unless it is listed in .github/audit-allowlist.json with a
 * review date that has not passed. Moderate and low advisories are printed
 * but do not fail the build.
 */
import allowlistFile from '../.github/audit-allowlist.json';

interface Advisory {
  url: string;
  title: string;
  severity: 'low' | 'moderate' | 'high' | 'critical';
  vulnerable_versions: string;
}

interface AllowlistEntry {
  id: string;
  package: string;
  reason: string;
  reviewDate: string;
}

const BLOCKING = new Set(['high', 'critical']);
const today = new Date().toISOString().slice(0, 10);
const allowlist = (allowlistFile as { entries: AllowlistEntry[] }).entries;

const proc = Bun.spawnSync(['bun', 'audit', '--json'], { stdout: 'pipe', stderr: 'pipe' });
const raw = proc.stdout.toString().trim();
if (!raw.startsWith('{')) {
  console.error('bun audit did not return JSON:\n', raw, proc.stderr.toString());
  process.exit(2);
}
const report = JSON.parse(raw) as Record<string, Advisory[]>;

let blocking = 0;
for (const [pkg, advisories] of Object.entries(report)) {
  for (const advisory of advisories) {
    const id = advisory.url.split('/').pop() ?? advisory.url;
    const line = `${advisory.severity.padEnd(8)} ${pkg} ${advisory.vulnerable_versions} ${id} ${advisory.title}`;
    if (!BLOCKING.has(advisory.severity)) {
      console.info(`  info  ${line}`);
      continue;
    }
    const accepted = allowlist.find((e) => e.id === id && e.package === pkg);
    if (accepted && accepted.reviewDate >= today) {
      console.info(`  allow ${line} (until ${accepted.reviewDate}: ${accepted.reason})`);
      continue;
    }
    const why = accepted ? ` (allowlist entry expired ${accepted.reviewDate})` : '';
    console.error(`  FAIL  ${line}${why}`);
    blocking += 1;
  }
}

if (blocking > 0) {
  console.error(
    `\n${blocking} blocking advisory(ies). Upgrade, override, or allowlist with a review date.`,
  );
  process.exit(1);
}
console.info('\nNo blocking advisories.');
