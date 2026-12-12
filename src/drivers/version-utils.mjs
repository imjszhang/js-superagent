const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;
const CALVER_RE = /^(\d{4})\.(\d{2})\.(\d{2})(?:-[0-9A-Za-z._-]+)?$/;

/** Parse strict SemVer 2.0.0 major.minor.patch[-prerelease] without build metadata. */
export function parseSemver(value) {
  if (typeof value !== 'string') return null;
  const match = SEMVER_RE.exec(value);
  if (!match) return null;
  let prerelease = [];
  if (match[4] !== undefined) {
    prerelease = match[4].split('.');
    if (prerelease.some(part => !part.length)) return null;
  }
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease,
  };
}

/** Compare two SemVer strings according to SemVer 2.0.0 precedence. */
export function compareSemver(a, b) {
  const left = parseSemver(a);
  const right = parseSemver(b);
  if (!left || !right) throw new Error('Invalid semver comparison input');
  for (const field of ['major', 'minor', 'patch']) {
    if (left[field] !== right[field]) return left[field] < right[field] ? -1 : 1;
  }
  const lp = left.prerelease;
  const rp = right.prerelease;
  if (!lp.length && !rp.length) return 0;
  if (!lp.length) return 1;
  if (!rp.length) return -1;
  const len = Math.max(lp.length, rp.length);
  for (let i = 0; i < len; i += 1) {
    if (lp[i] === undefined) return -1;
    if (rp[i] === undefined) return 1;
    const li = lp[i];
    const ri = rp[i];
    if (li === ri) continue;
    const lNum = /^\d+$/.test(li);
    const rNum = /^\d+$/.test(ri);
    if (lNum && rNum) {
      const ln = Number(li);
      const rn = Number(ri);
      if (ln !== rn) return ln < rn ? -1 : 1;
      continue;
    }
    if (lNum !== rNum) return lNum ? -1 : 1;
    return li < ri ? -1 : 1;
  }
  return 0;
}

/** Return true iff both SemVer strings are valid and version >= minimum. */
export function isSemverAtLeast(version, minimum) {
  if (!parseSemver(version) || !parseSemver(minimum)) return false;
  return compareSemver(version, minimum) >= 0;
}

/** Parse CalVer YYYY.MM.DD[-suffix] into [year, month, day]. */
export function parseCalver(value) {
  if (typeof value !== 'string') return null;
  const match = CALVER_RE.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return [year, month, day];
}

/** Return true iff both CalVer strings are valid and version >= minimum by date. */
export function isCalverAtLeast(version, minimum) {
  const left = parseCalver(version);
  const right = parseCalver(minimum);
  if (!left || !right) return false;
  for (let i = 0; i < 3; i += 1) {
    if (left[i] !== right[i]) return left[i] > right[i];
  }
  return true;
}
