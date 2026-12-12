// DIVE module 1 — Domain Identity Intelligence.
//
// Input:  raw user text (a domain, hostname or URL).
// Output: a normalised identity: ASCII and Unicode forms, the registrable
//         domain under the Public Suffix List, the label and suffix, any
//         subdomain, IDN script facts and an explicit status.
// Limits: Unicode→ASCII uses the platform's WHATWG URL parser (UTS-46).
//         Suffix rules come from the vendored PSL snapshot; a suffix added
//         after that snapshot is reported as unsupported until it is rebuilt.

export const MAX_LABEL = 63;
export const MAX_NAME = 253;

// ---------------------------------------------------------------- Punycode
// RFC 3492, decode and encode, used to show and analyse IDN labels.
const BASE = 36, TMIN = 1, TMAX = 26, SKEW = 38, DAMP = 700, INITIAL_BIAS = 72, INITIAL_N = 128;

function adapt(delta, numPoints, firstTime) {
  delta = firstTime ? Math.floor(delta / DAMP) : delta >> 1;
  delta += Math.floor(delta / numPoints);
  let k = 0;
  while (delta > ((BASE - TMIN) * TMAX) >> 1) { delta = Math.floor(delta / (BASE - TMIN)); k += BASE; }
  return k + Math.floor(((BASE - TMIN + 1) * delta) / (delta + SKEW));
}
const digitOf = cp => cp - 48 < 10 ? cp - 22 : cp - 65 < 26 ? cp - 65 : cp - 97 < 26 ? cp - 97 : BASE;
const charOf = d => d + 22 + 75 * (d < 26);

export function punycodeDecode(input) {
  const output = [];
  let i = 0, n = INITIAL_N, bias = INITIAL_BIAS;
  let basic = input.lastIndexOf('-');
  if (basic < 0) basic = 0;
  for (let j = 0; j < basic; j++) {
    if (input.charCodeAt(j) >= 0x80) throw new Error('invalid punycode');
    output.push(input.charCodeAt(j));
  }
  for (let index = basic > 0 ? basic + 1 : 0; index < input.length;) {
    const oldi = i;
    for (let w = 1, k = BASE; ; k += BASE) {
      if (index >= input.length) throw new Error('invalid punycode');
      const digit = digitOf(input.charCodeAt(index++));
      if (digit >= BASE) throw new Error('invalid punycode');
      i += digit * w;
      const t = k <= bias ? TMIN : k >= bias + TMAX ? TMAX : k - bias;
      if (digit < t) break;
      w *= BASE - t;
    }
    const len = output.length + 1;
    bias = adapt(i - oldi, len, oldi === 0);
    n += Math.floor(i / len);
    i %= len;
    output.splice(i++, 0, n);
  }
  return String.fromCodePoint(...output);
}

export function punycodeEncode(input) {
  const cps = Array.from(input).map(c => c.codePointAt(0));
  let n = INITIAL_N, delta = 0, bias = INITIAL_BIAS;
  const output = cps.filter(c => c < 0x80).map(c => String.fromCharCode(c));
  let h = output.length;
  const b = h;
  if (b) output.push('-');
  while (h < cps.length) {
    const m = Math.min(...cps.filter(c => c >= n));
    delta += (m - n) * (h + 1);
    n = m;
    for (const c of cps) {
      if (c < n) delta++;
      if (c === n) {
        let q = delta;
        for (let k = BASE; ; k += BASE) {
          const t = k <= bias ? TMIN : k >= bias + TMAX ? TMAX : k - bias;
          if (q < t) break;
          output.push(String.fromCharCode(charOf(t + ((q - t) % (BASE - t)))));
          q = Math.floor((q - t) / (BASE - t));
        }
        output.push(String.fromCharCode(charOf(q)));
        bias = adapt(delta, h + 1, h === b);
        delta = 0;
        h++;
      }
    }
    delta++; n++;
  }
  return output.join('');
}

export function labelToUnicode(label) {
  if (!label.startsWith('xn--')) return label;
  try { return punycodeDecode(label.slice(4)); } catch { return null; }
}

export function toUnicode(ascii) {
  return ascii.split('.').map(l => labelToUnicode(l) ?? l).join('.');
}

function toAsciiHost(host) {
  // The WHATWG URL parser applies UTS-46 processing (case folding, NFC,
  // IDNA mapping and Punycode). It is available in browsers and Node.
  try {
    const u = new URL(`http://${host}/`);
    return u.hostname;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- Scripts
const SCRIPTS = ['Latin', 'Cyrillic', 'Greek', 'Arabic', 'Hebrew', 'Han', 'Hiragana', 'Katakana', 'Hangul', 'Thai', 'Devanagari', 'Armenian', 'Georgian'];
const SCRIPT_RES = SCRIPTS.map(s => [s, new RegExp(`\\p{Script=${s}}`, 'u')]);
const LATIN_LOOKALIKE_CYRILLIC = /^[аеорсухіјѕԁԛԝӏһԍ\d-]+$/u;

export function scriptProfile(unicodeLabel) {
  const found = new Set();
  for (const ch of unicodeLabel) {
    if (/[0-9-]/.test(ch)) continue;
    const hit = SCRIPT_RES.find(([, re]) => re.test(ch));
    found.add(hit ? hit[0] : 'Other');
  }
  const scripts = [...found];
  const japanese = scripts.every(s => ['Han', 'Hiragana', 'Katakana'].includes(s));
  const mixed = scripts.length > 1 && !japanese;
  const confusable =
    (mixed && scripts.includes('Latin') && (scripts.includes('Cyrillic') || scripts.includes('Greek'))) ||
    (scripts.length === 1 && scripts[0] === 'Cyrillic' && LATIN_LOOKALIKE_CYRILLIC.test(unicodeLabel));
  const latinDiacritics = scripts.length === 1 && scripts[0] === 'Latin' && /[^\x00-\x7f]/.test(unicodeLabel);
  return { scripts, mixed, confusable, latinDiacritics };
}

export function foldLatin(text) {
  return text.normalize('NFD').replace(/\p{M}/gu, '').replace(/ß/g, 'ss').replace(/æ/g, 'ae').replace(/œ/g, 'oe').replace(/ø/g, 'o').replace(/đ/g, 'd').replace(/ł/g, 'l');
}

// ---------------------------------------------------------------- Parsing
const LDH = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

function fail(code, message, extra = {}) {
  return { ok: false, error: { code, message }, ...extra };
}

// ---------------------------------------------------------------- Host integrity
// Browsers' host parsing (UTS-46) silently deletes some characters, such as
// ZERO WIDTH SPACE and SOFT HYPHEN, so "a\u200Bb.com" would be read as a
// different name, "ab.com". Such input is rejected before any conversion so the
// analysed identity is always the one the visitor sees. ZERO WIDTH NON-JOINER
// and ZERO WIDTH JOINER are the exception: IDNA allows them in limited contexts
// (CONTEXTJ), so they are left to the IDNA processing and rejected afterwards
// if they did not survive it.
const DEFAULT_IGNORABLE = /\p{Default_Ignorable_Code_Point}/u;
const JOINERS = /[\u200C\u200D]/u;
const HIDDEN_NAMES = {
  0x00ad: 'SOFT HYPHEN', 0x034f: 'COMBINING GRAPHEME JOINER', 0x061c: 'ARABIC LETTER MARK', 0x180e: 'MONGOLIAN VOWEL SEPARATOR',
  0x200b: 'ZERO WIDTH SPACE', 0x200c: 'ZERO WIDTH NON-JOINER', 0x200d: 'ZERO WIDTH JOINER', 0x200e: 'LEFT-TO-RIGHT MARK', 0x200f: 'RIGHT-TO-LEFT MARK',
  0x2060: 'WORD JOINER', 0xfeff: 'ZERO WIDTH NO-BREAK SPACE',
};

export function hiddenCharacter(text) {
  for (const ch of text) {
    if (DEFAULT_IGNORABLE.test(ch) && !JOINERS.test(ch)) {
      const cp = ch.codePointAt(0);
      const hex = cp.toString(16).toUpperCase().padStart(4, '0');
      return `U+${hex}${HIDDEN_NAMES[cp] ? ` ${HIDDEN_NAMES[cp]}` : ''}`;
    }
  }
  return null;
}

// An "xn--" label must be a valid A-label: it decodes to a non-empty label with
// at least one non-ASCII character, and that label encodes back to the same
// A-label under IDNA processing. Runtimes differ on which malformed A-labels
// their URL parser rejects, so this is checked here, the same way everywhere.
function validALabel(label) {
  const decoded = labelToUnicode(label);
  if (!decoded || !/[^\x00-\x7f]/.test(decoded)) return false;
  if (punycodeEncode(decoded) !== label.slice(4)) return false;
  const again = toAsciiHost(`${decoded}.invalid`);
  return again !== null && again.split('.')[0] === label;
}

export function parseInput(raw) {
  const notes = [];
  if (typeof raw !== 'string') return fail('empty', 'Enter a domain name, for example example.com.');
  let text = raw.trim();
  if (!text) return fail('empty', 'Enter a domain name, for example example.com.');
  if (text.length > 2048) return fail('too_long', 'The input is too long to be a domain name.');
  const hidden = hiddenCharacter(text);
  if (hidden) return fail('hidden_characters', `The name contains an invisible character (${hidden}). Web browsers silently remove it, which would analyse a different name. Retype the name without it.`);
  if (/\s/.test(text)) return fail('whitespace', 'A domain name cannot contain spaces.');

  const scheme = text.match(/^([a-z][a-z0-9+.-]*):\/\//i);
  if (scheme) {
    if (!/^https?$/i.test(scheme[1])) return fail('unsupported_scheme', `Only web addresses (http or https) can be read; "${scheme[1]}:" is not supported.`);
    notes.push(`Read the host name from a ${scheme[1].toLowerCase()} address.`);
    text = text.slice(scheme[0].length);
  } else if (text.startsWith('//')) {
    text = text.slice(2);
  }
  // Under the URL standard a backslash ends the host of a web address just like "/", so text
  // such as "https://foo.com\\@ab.com/" names foo.com, not ab.com. A backslash before the first
  // "/", "?" or "#" is ambiguous here and is refused before any user information is stripped;
  // a backslash later in a path is ignored with the rest of the path.
  const cut = text.search(/[/?#]/);
  const backslash = text.indexOf('\\');
  if (backslash >= 0 && (cut < 0 || backslash < cut)) return fail('ambiguous_separator', 'The input contains a backslash ("\\") where the domain name should be, so it is not clear which domain is meant. Enter the domain on its own, for example example.com.');
  if (cut >= 0) { notes.push('Ignored the path, query or fragment after the host name.'); text = text.slice(0, cut); }
  if (text.includes('@')) {
    if (scheme) { text = text.slice(text.lastIndexOf('@') + 1); notes.push('Ignored user information before "@".'); }
    else return fail('email', 'This looks like an e-mail address. Enter only the domain after "@".');
  }
  if (text.startsWith('[')) return fail('ip_address', 'IP addresses are not domain names.');
  const port = text.match(/:(\d{1,5})$/);
  if (port) {
    if (Number(port[1]) > 65535) return fail('invalid_port', `Port ${port[1]} is not a valid port number.`);
    text = text.slice(0, -port[0].length); notes.push(`Ignored port ${port[1]}.`);
  }
  if (text.includes(':')) return fail('invalid_characters', 'The host name contains an unexpected ":".');
  // Host integrity: a percent-encoded host ("a%E2%80%8Bb.com", "x%6e--a.com") would be
  // decoded by the URL parser after the checks below, hiding invisible characters,
  // malformed A-labels or dots. Encoded hosts are refused; encoding in a path, query or
  // fragment has already been set aside above and is not affected.
  if (text.includes('%')) return fail('percent_encoded', 'The host name is percent-encoded ("%"). Enter the domain itself in plain letters, for example café.fr or example.com.');
  // IDNA treats the ideographic, full-width and half-width full stops as label separators.
  // They are converted here, visibly, so every later check sees the same labels.
  if (/[\u3002\uff0e\uff61]/.test(text)) { text = text.replace(/[\u3002\uff0e\uff61]/g, '.'); notes.push('Read full-width or ideographic full stops as dots.'); }
  if (text.endsWith('.')) { text = text.slice(0, -1); notes.push('Removed the trailing dot of a fully qualified name.'); }
  if (!text) return fail('empty', 'Enter a domain name, for example example.com.');
  if (/\.\./.test(text) || text.startsWith('.')) return fail('empty_label', 'The name contains an empty label (two dots in a row).');
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(text)) return fail('ip_address', 'IP addresses are not domain names.');
  if (!text.includes('.')) return fail('no_suffix', 'Add the extension, for example .com.');

  const lowered = text.toLowerCase();
  if (lowered !== text) notes.push('Converted to lower case.');
  for (const label of lowered.split('.')) {
    if (label.startsWith('xn--') && !validALabel(label)) return fail('invalid_punycode', `"${label}" is not valid Punycode.`);
  }
  const ascii = toAsciiHost(text);
  if (!ascii) return fail('invalid_characters', 'The name contains characters that are not allowed in domain names.');
  if (JOINERS.test(text) && !JOINERS.test(toUnicode(ascii))) return fail('hidden_characters', 'The name contains a zero-width joiner that is not allowed in this position. Retype the name without it.');
  if (ascii.length > MAX_NAME) return fail('name_too_long', `A domain name can have at most ${MAX_NAME} characters.`);
  const labels = ascii.split('.');
  for (const label of labels) {
    if (!label) return fail('empty_label', 'The name contains an empty label.');
    if (label.length > MAX_LABEL) return fail('label_too_long', `Each part of a domain name can have at most ${MAX_LABEL} characters ("${label.slice(0, 20)}…" has ${label.length}).`);
    if (!LDH.test(label)) {
      if (label.startsWith('-') || label.endsWith('-')) return fail('hyphen_edge', `"${label}" starts or ends with a hyphen, which domain names do not allow.`);
      return fail('invalid_characters', `"${label}" contains characters that are not allowed in domain names.`);
    }
    if (label.slice(2, 4) === '--') {
      if (!label.startsWith('xn--')) return fail('reserved_hyphens', `"${label}" has hyphens in the third and fourth positions, which are reserved.`);
      // Checked again after IDNA processing, with the same strict round trip as above.
      if (!validALabel(label)) return fail('invalid_punycode', `"${label}" is not valid Punycode.`);
    }
  }
  if (/^\d+$/.test(labels[labels.length - 1])) return fail('numeric_tld', 'An extension cannot be all digits.');
  const unicode = toUnicode(ascii);
  if (/[^\x00-\x7f]/.test(text)) {
    if (labels.some(l => l.startsWith('xn--'))) notes.push('Converted the internationalised name to its Punycode (ASCII) form for lookups.');
    else notes.push('Converted full-width or compatibility characters to their standard form.');
  }
  return { ok: true, input: raw, ascii, unicode, labels, notes };
}

// ---------------------------------------------------------------- PSL
function matchSuffix(labels, rules) {
  // Returns the number of labels in the longest matching public suffix, or 0.
  let best = 0;
  for (let i = 0; i < labels.length; i++) {
    const candidate = labels.slice(i).join('.');
    const size = labels.length - i;
    if (rules.exception.has(candidate)) return size - 1;
    if (rules.exact.has(candidate) && size > best) best = size;
    if (i + 1 < labels.length + 1 && rules.wildcard.has(labels.slice(i + 1).join('.')) && size > best && i + 1 <= labels.length - 1) best = size;
  }
  return best;
}

export function registrableDomain(ascii, psl, { icannOnly = false } = {}) {
  const labels = ascii.split('.');
  const icannSize = matchSuffix(labels, psl.icann);
  const privateSize = icannOnly ? 0 : matchSuffix(labels, psl.private);
  const knownTld = psl.icann.exact.has(labels[labels.length - 1]) || psl.icann.wildcard.has(labels[labels.length - 1]);
  const suffixSize = Math.max(icannSize, privateSize);
  const result = {
    knownTld,
    icannSuffix: icannSize ? labels.slice(-icannSize).join('.') : null,
    suffix: suffixSize ? labels.slice(-suffixSize).join('.') : null,
    suffixType: privateSize > icannSize ? 'private' : icannSize ? 'icann' : null,
    isSuffixOnly: suffixSize === labels.length,
  };
  if (!suffixSize || suffixSize >= labels.length) return { ...result, registrable: null, label: null, subdomain: null };
  const regLabels = labels.slice(-(suffixSize + 1));
  return {
    ...result,
    registrable: regLabels.join('.'),
    label: regLabels[0],
    subdomain: labels.length > regLabels.length ? labels.slice(0, labels.length - regLabels.length).join('.') : null,
    icannRegistrable: icannSize && icannSize < labels.length ? labels.slice(-(icannSize + 1)).join('.') : null,
  };
}

// ---------------------------------------------------------------- Identity
export async function analyzeIdentity(raw, data) {
  const parsed = parseInput(raw);
  if (!parsed.ok) {
    return { status: 'invalid', input: raw, error: parsed.error, notes: [], facts: [] };
  }
  const psl = await data.psl();
  const tld = await data.tld();
  const reg = registrableDomain(parsed.ascii, psl);
  const facts = [];
  const notes = [...parsed.notes];
  const base = { input: raw, normalized: { ascii: parsed.ascii, unicode: parsed.unicode }, pslVersion: psl.version };

  if (!reg.knownTld) {
    const t = parsed.labels[parsed.labels.length - 1];
    const reserved = tld.reserved.tlds.includes(t);
    return {
      ...base, status: reserved ? 'reserved' : 'unsupported', notes, facts,
      error: reserved
        ? { code: 'reserved_tld', message: `".${t}" is reserved by Internet standards and is never registrable.` }
        : { code: 'unknown_suffix', message: `".${t}" is not a delegated top-level domain in the Public Suffix List snapshot (${psl.version}).` },
    };
  }
  if (reg.isSuffixOnly || !reg.registrable) {
    return { ...base, status: 'unsupported', notes, facts, error: { code: 'suffix_only', message: `"${parsed.ascii}" is itself a public suffix, not a registrable domain.` } };
  }

  let status = 'valid';
  let analysed = reg.registrable;
  if (reg.suffixType === 'private') {
    status = 'private_suffix';
    analysed = reg.icannRegistrable || reg.registrable;
    notes.push(`"${reg.suffix}" is a privately operated suffix: names under it are allocated by that operator, not by a domain registry. Registry-level analysis applies to ${toUnicode(analysed)}.`);
  } else if (reg.subdomain) {
    status = 'subdomain';
    notes.push(`"${reg.subdomain}" is a subdomain. Subdomains are not registered separately, so the analysis applies to the registrable domain ${toUnicode(reg.registrable)}.`);
  }
  const final = registrableDomain(analysed, psl, { icannOnly: status === 'private_suffix' });
  const label = final.label;
  const suffix = final.suffix;
  const labelUnicode = labelToUnicode(label) ?? label;
  const isIDN = label.startsWith('xn--') || suffix.split('.').some(l => l.startsWith('xn--'));
  const scripts = scriptProfile(labelUnicode);
  const lexicalForm = scripts.latinDiacritics ? foldLatin(labelUnicode) : (isIDN ? null : label);
  const reservedLabel = tld.reserved.second_level_labels.includes(label);
  const profile = tld.profiles[suffix] || tld.profiles[suffix.split('.').pop()] || null;

  facts.push({ fact: `Registrable domain: ${toUnicode(analysed)}`, source: `Public Suffix List ${psl.version}` });
  facts.push({ fact: `Public suffix: .${toUnicode(suffix)} (${final.suffixType === 'private' ? 'private' : 'ICANN'} section)`, source: `Public Suffix List ${psl.version}` });
  if (isIDN) facts.push({ fact: `Internationalised name: ${labelUnicode} = ${label}`, source: 'RFC 3492 Punycode' });
  if (reservedLabel) notes.push(`"${label}" is reserved for documentation by RFC 2606 and is not available for registration.`);

  return {
    ...base,
    status: reservedLabel ? 'reserved' : status,
    reserved: reservedLabel,
    registrable: { ascii: analysed, unicode: toUnicode(analysed) },
    label, labelUnicode, lexicalForm,
    suffix, suffixUnicode: toUnicode(suffix), suffixType: final.suffixType,
    tld: suffix.split('.').pop(),
    subdomain: reg.subdomain,
    isIDN, scripts,
    extension: profile ? { ...profile } : { class: 'unknown', semantic: [] },
    length: Array.from(labelUnicode).length,
    notes, facts,
  };
}
