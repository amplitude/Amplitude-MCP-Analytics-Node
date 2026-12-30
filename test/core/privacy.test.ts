import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  compileCustomRedactionPatterns,
  createContentHash,
  isBase64DataUrl,
  isRawBase64,
  isValidUrl,
  PrivacyConfig,
  REDACTED_CONTENT_PLACEHOLDER,
  REDACTED_IMAGE_PLACEHOLDER,
  redactBase64Content,
  redactPiiPatterns,
} from '../../src/core/privacy.js';
import { ConfigurationError } from '../../src/exceptions.js';

const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('isBase64DataUrl', () => {
  it('detects base64 data URLs', () => {
    expect(isBase64DataUrl('data:image/png;base64,iVBOR...')).toBe(true);
    expect(isBase64DataUrl('https://example.com')).toBe(false);
  });

  it('detects data URLs with MIME parameters or an omitted MIME type', () => {
    expect(isBase64DataUrl('data:image/png;charset=utf-8;base64,AAA=')).toBe(true);
    expect(isBase64DataUrl('data:;base64,AAA=')).toBe(true);
    expect(isBase64DataUrl('data:text/plain,hello')).toBe(false);
  });
});

describe('isValidUrl', () => {
  it('recognizes absolute and relative URLs', () => {
    expect(isValidUrl('https://example.com/path')).toBe(true);
    expect(isValidUrl('./relative/path')).toBe(true);
    expect(isValidUrl('../up')).toBe(true);
    expect(isValidUrl('not a url')).toBe(false);
  });
});

describe('isRawBase64', () => {
  it('detects raw base64 strings', () => {
    expect(isRawBase64(PNG_BASE64)).toBe(true);
    expect(isRawBase64('short')).toBe(false);
    expect(isRawBase64('https://example.com')).toBe(false);
  });

  it('does not flag ULIDs, hex tokens, or UUIDs without dashes', () => {
    expect(isRawBase64('01KRESR2V3E22E29C3JBB8FR8Z')).toBe(false);
    expect(isRawBase64('01ARZ3NDEKTSV4RRFFQ69G5FAV')).toBe(false);
    expect(isRawBase64('a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4')).toBe(false);
    expect(isRawBase64('550e8400e29b41d4a716446655440000')).toBe(false);
  });
});

describe('createContentHash', () => {
  it('returns a stable SHA-256 hash and an empty string for null', () => {
    expect(createContentHash('hello')).toBe(createContentHash('hello'));
    expect(createContentHash('hello')).toHaveLength(64);
    expect(createContentHash('input-a')).not.toBe(createContentHash('input-b'));
    expect(createContentHash(null)).toBe('');
  });
});

describe('redactBase64Content', () => {
  it('redacts base64 data URLs and raw base64 images', () => {
    expect(redactBase64Content('data:image/png;base64,iVBOR')).toBe(REDACTED_IMAGE_PLACEHOLDER);
    expect(redactBase64Content(PNG_BASE64)).toBe(REDACTED_IMAGE_PLACEHOLDER);
  });

  it('redacts a raw JPEG payload even though it starts with /', () => {
    const jpeg = `/9j/${'A'.repeat(18)}==`;
    expect(redactBase64Content(jpeg)).toBe(REDACTED_IMAGE_PLACEHOLDER);
    expect(redactBase64Content('/images/photo.jpg')).toBe('/images/photo.jpg');
  });

  it('leaves non-strings unchanged', () => {
    expect(redactBase64Content(42)).toBe(42);
    expect(redactBase64Content(null)).toBe(null);
    expect(redactBase64Content(undefined)).toBeUndefined();
  });
});

describe('redactPiiPatterns', () => {
  it('redacts emails, phones, SSNs, credit cards, and IP addresses', () => {
    expect(redactPiiPatterns('Contact user@example.com for info')).toBe('Contact [email] for info');
    expect(redactPiiPatterns('Call (555) 123-4567')).toBe('Call [phone]');
    expect(redactPiiPatterns('Call 555-123-4567')).toBe('Call [phone]');
    expect(redactPiiPatterns('Call +14155552671 today')).toBe('Call [phone] today');
    expect(redactPiiPatterns('Call +44 20 7946 0958 today')).toBe('Call [phone] today');
    expect(redactPiiPatterns('Call +1 (415) 555-2671 today')).toBe('Call [phone] today');
    expect(redactPiiPatterns('Call +44-20-7946-0958 today')).toBe('Call [phone] today');
    expect(redactPiiPatterns('SSN: 123-45-6789')).toBe('SSN: [ssn]');
    expect(redactPiiPatterns('SSN: 123 45 6789')).toBe('SSN: [ssn]');
    expect(redactPiiPatterns('Card: 4111 1111 1111 1111')).toBe('Card: [credit_card]');
    expect(redactPiiPatterns('Server at 192.168.1.1 is down')).toBe('Server at [ip_address] is down');
    expect(redactPiiPatterns('IPv6: 2001:0db8:85a3:0000:0000:8a2e:0370:7334')).toBe(
      'IPv6: [ip_address]',
    );
    expect(redactPiiPatterns('loopback ::1')).toBe('loopback [ip_address]');
    expect(redactPiiPatterns('see http://[::1]:8080/health')).toBe('see http://[ip_address]:8080/health');
    expect(redactPiiPatterns('addr 2001:db8:: is trailing')).toBe('addr [ip_address] is trailing');
    expect(redactPiiPatterns('addr 2001:db8::1:2 is compressed')).toBe(
      'addr [ip_address] is compressed',
    );
  });

  it.each([
    '4222222222222',
    '4222 2222 2222 2',
    '4222-2222-2222-2',
    '378282246310005',
    '3782 822463 10005',
    '3782-822463-10005',
    '4111111111111111',
    '4111 1111 1111 1111',
    '4111-1111-1111-1111',
    '4111.1111.1111.1111',
    '411 111 1111 111111',
    '4000000000000000006',
    '4000 0000 0000 0000 006',
    '4000-0000-0000-0000-006',
  ])('redacts a Luhn-valid card: %s', (card) => {
    expect(redactPiiPatterns(card)).toBe('[credit_card]');
  });

  it('redacts the longest Luhn-valid leading prefix ending at a separator', () => {
    expect(redactPiiPatterns('4111 1111 1111 1111 123')).toBe('[credit_card] 123');
    expect(redactPiiPatterns('4111-1111-1111-1111-3.23')).toBe('[credit_card].23');
  });

  it.each([
    '4111 1111 1111 1112',
    '4111111111111112',
    '4111111111111111123',
    '40000000000000000060',
    'account4111111111111111',
    '4111111111111111_id',
  ])('leaves non-card numbers intact: %s', (number) => {
    expect(redactPiiPatterns(number)).toBe(number);
  });

  it('redacts a card adjacent to non-ASCII letters', () => {
    expect(redactPiiPatterns('卡4111111111111111号')).toBe('卡[credit_card]号');
  });

  it('does not treat scope-resolution operators as IPv6', () => {
    expect(redactPiiPatterns('std::vector and a[::2]')).toBe('std::vector and a[::2]');
  });

  it('redacts Unicode email local parts and domains', () => {
    expect(redactPiiPatterns('write josé@example.com')).toBe('write [email]');
    expect(redactPiiPatterns('write δοκιμή@example.com')).toBe('write [email]');
    expect(redactPiiPatterns('write test@пример.рф')).toBe('write [email]');
  });

  it('redacts emails immediately followed by digits or underscores', () => {
    expect(redactPiiPatterns('alice@example.com1')).toBe('[email]1');
    expect(redactPiiPatterns('alice@example.com_id')).toBe('[email]_id');
    expect(redactPiiPatterns('alice@mail.example.com_1')).toBe('[email]_1');
    expect(redactPiiPatterns('alice@mail.example.com1')).toBe('[email]1');
  });

  it('keeps standard emails, non-emails, and longer alphabetic TLDs behaving as expected', () => {
    expect(redactPiiPatterns('alice@example.com')).toBe('[email]');
    expect(redactPiiPatterns('alice@example.company')).toBe('[email]');
    expect(redactPiiPatterns('alice@example')).toBe('alice@example');
    expect(redactPiiPatterns('alice@example.c')).toBe('alice@example.c');
    expect(redactPiiPatterns('not-an-email')).toBe('not-an-email');
    const overlongTld = `alice@example.${'a'.repeat(64)}`;
    expect(redactPiiPatterns(overlongTld)).toBe(overlongTld);
  });

  it('matches emails in linear time on long local-part-like runs', () => {
    const run = `${'a.'.repeat(50_000)}`;
    const start = performance.now();
    expect(redactPiiPatterns(run)).toBe(run);
    expect(performance.now() - start).toBeLessThan(1_000);
  });

  it('redacts repeatedly — global patterns do not skip later calls', () => {
    expect(redactPiiPatterns('a@b.com')).toBe('[email]');
    expect(redactPiiPatterns('c@d.com')).toBe('[email]');
  });

  it('returns non-strings unchanged', () => {
    expect(redactPiiPatterns(42 as unknown as string)).toBe(42);
  });
});

describe('PrivacyConfig', () => {
  it('masks sensitive keys (including non-string values) without masking token metadata', () => {
    const privacy = new PrivacyConfig();
    const payload = {
      Authorization: 'anything',
      apiKey: 123,
      'x-API-key': 'anything',
      client_secret: { opaque: 'anything' },
      nested: [{ access_token: 'anything', 'Set-Cookie': ['anything'], password: false }],
      max_tokens: 5,
      token_count: 6,
      tokenizer: 'test',
    };
    expect(privacy.redactValue(payload)).toEqual({
      Authorization: '[REDACTED]',
      apiKey: '[REDACTED]',
      'x-API-key': '[REDACTED]',
      client_secret: '[REDACTED]',
      nested: [{ access_token: '[REDACTED]', 'Set-Cookie': '[REDACTED]', password: '[REDACTED]' }],
      max_tokens: 5,
      token_count: 6,
      tokenizer: 'test',
    });
    expect(new PrivacyConfig({ redactPii: false }).redactValue(payload)).toEqual(payload);
  });

  it.each([
    `sk-${'a'.repeat(20)}`, `pk-${'a'.repeat(20)}`, `rk-${'a'.repeat(20)}`,
    `ghp_${'a'.repeat(36)}`, `github_pat_${'a'.repeat(22)}`, `glpat-${'a'.repeat(20)}`,
    'xoxb-fake-token-placeholder', 'xapp-fake-token-placeholder', `npm_${'a'.repeat(36)}`,
    `AIza${'a'.repeat(35)}`, `AKIA${'X'.repeat(16)}`, `ASIA${'X'.repeat(16)}`,
    'eyJexample.example.signature', 'Bearer fake.token', 'Basic ZXhhbXBsZTpmYWtl',
    '-----BEGIN ENCRYPTED PRIVATE KEY-----\nnot-a-real-key\n-----END ENCRYPTED PRIVATE KEY-----',
  ])('masks synthetic credential %s', (credential) => {
    expect(redactPiiPatterns(`begin ${credential} end`)).toBe('begin [REDACTED] end');
  });

  it('masks URL userinfo before email rules and tolerates incomplete PEM blocks', () => {
    expect(redactPiiPatterns('postgres://user:pass@example.com/db user@example.com Basic setup')).toBe(
      'postgres://[REDACTED]@example.com/db [email] Basic setup',
    );
    expect(redactPiiPatterns('key: -----BEGIN PRIVATE KEY-----\nnot-a-real-key')).toBe('key: [REDACTED]');
    expect(redactPiiPatterns('')).toBe('');
  });

  it('redacts credential-like emails without affecting URL userinfo', () => {
    expect(redactPiiPatterns('sk_live_1234567890abcdef@example.com https://user:pass@host')).toBe(
      '[email] https://[REDACTED]@host',
    );
  });

  it('caps string leaves after custom redaction and leaves capped values unchanged', () => {
    const privacy = new PrivacyConfig({ customRedactionPatterns: ['sensitive'] });
    const options = { maxStringLength: 12 };
    const redacted = privacy.redactValue(['', 'sensitive', { note: 'sensitive and more' }], options);
    expect(redacted).toEqual(['', '[REDACTED]', { note: '[REDACTED] …' }]);
    expect(privacy.redactValue(redacted, options)).toEqual(redacted);
    expect(privacy.redactValue('123456789012')).toBe('123456789012');
  });

  it('does not split an emoji at the UTF-16 cutoff', () => {
    const privacy = new PrivacyConfig();
    expect(privacy.redactValue('abc😀def', { maxStringLength: 5 })).toBe('abc…');
    expect(privacy.redactValue('abc😀def', { maxStringLength: 6 })).toBe('abc😀…');
  });

  it('detects base64 before custom rules alter it and again after custom redaction', () => {
    const privacy = new PrivacyConfig({
      customRedactionPatterns: ['AAA'],
      customRedactionFn: (text) => text === 'new image' ? PNG_BASE64 : text,
    });
    expect(privacy.redactValue(PNG_BASE64)).toBe(REDACTED_IMAGE_PLACEHOLDER);
    expect(privacy.redactValue('new image')).toBe(REDACTED_IMAGE_PLACEHOLDER);
  });

  it('walks nested objects and arrays, and leaves keys and primitives alone', () => {
    const privacy = new PrivacyConfig();
    expect(
      privacy.redactValue({
        note: 'reach user@x.com',
        count: 3,
        ok: true,
        empty: null,
        nested: { email: 'a@b.com' },
        list: ['c@d.com', 1],
      }),
    ).toEqual({
      note: 'reach [email]',
      count: 3,
      ok: true,
      empty: null,
      nested: { email: '[email]' },
      list: ['[email]', 1],
    });
  });

  it('preserves Date values instead of walking them into empty objects', () => {
    const when = new Date('2026-10-14T00:00:00.000Z');
    const privacy = new PrivacyConfig({ redactPii: false });
    expect(privacy.redactValue({ when })).toEqual({ when });
    expect(privacy.redactValue(when)).toBe(when);
  });

  it('replaces a value that is entirely a base64 image', () => {
    const privacy = new PrivacyConfig({ redactPii: false });
    expect(privacy.redactValue(PNG_BASE64)).toBe(REDACTED_IMAGE_PLACEHOLDER);
    expect(privacy.redactValue(`data:image/png;base64,${PNG_BASE64}`)).toBe(
      REDACTED_IMAGE_PLACEHOLDER,
    );
  });

  it('throws ConfigurationError for an invalid custom regex', () => {
    expect(
      () => new PrivacyConfig({ redactPii: false, customRedactionPatterns: ['(', 'secret-\\d+'] }),
    ).toThrow(ConfigurationError);
  });

  it('throws ConfigurationError for a malformed pattern entry or non-function fn', () => {
    expect(() =>
      compileCustomRedactionPatterns([
        { pattern: 'x' } as unknown as { pattern: string; replacement: string },
      ]),
    ).toThrow(/customRedactionPatterns\[0\] must be a string/);
    expect(
      () => new PrivacyConfig({ customRedactionFn: 42 as unknown as (text: string) => string }),
    ).toThrow(ConfigurationError);
  });

  it('applies a pattern object replacement after built-in patterns', () => {
    const privacy = new PrivacyConfig({
      customRedactionPatterns: [{ pattern: '\\bACME-\\d+\\b', replacement: '[ticket]' }],
    });
    expect(privacy.redactText('user@x.com filed ACME-12')).toBe('[email] filed [ticket]');
  });

  it('replaces content when customRedactionFn throws, and logs only the error type once', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const throwing = new PrivacyConfig({
      redactPii: false,
      customRedactionFn: (text) => {
        throw new TypeError(`cannot handle ${text}`);
      },
    });
    expect(throwing.redactText('secret jane@example.com')).toBe(REDACTED_CONTENT_PLACEHOLDER);
    expect(throwing.redactText('second value')).toBe(REDACTED_CONTENT_PLACEHOLDER);

    expect(error).toHaveBeenCalledTimes(1);
    const logged = String(error.mock.calls[0]?.[0]);
    expect(logged).toContain('TypeError');
    expect(logged).not.toContain('jane@example.com');
    expect(logged).not.toContain('cannot handle');
  });

  it('replaces content when customRedactionFn returns a non-string', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const wrongType = new PrivacyConfig({
      redactPii: false,
      customRedactionFn: () => 42 as unknown as string,
    });
    expect(wrongType.redactText('keep me')).toBe(REDACTED_CONTENT_PLACEHOLDER);
  });
});
