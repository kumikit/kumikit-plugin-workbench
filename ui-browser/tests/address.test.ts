import { describe, expect, it } from 'vitest';

import { applyPortProxy, parseAddress, titleFromUrl, toDisplayUrl } from '../src/address';

describe('parseAddress', () => {
  it('accepts full http and https URLs', () => {
    expect(parseAddress('https://example.com/docs?q=1#top')).toEqual({
      ok: true,
      url: 'https://example.com/docs?q=1#top',
    });
    expect(parseAddress('http://example.org:8080/health')).toEqual({
      ok: true,
      url: 'http://example.org:8080/health',
    });
  });

  it('parses bare hostnames as https and preserves paths and ports', () => {
    expect(parseAddress('example.com')).toEqual({
      ok: true,
      url: 'https://example.com/',
    });
    expect(parseAddress('docs.kumikit.dev/spec/07?tab=tools#top')).toEqual({
      ok: true,
      url: 'https://docs.kumikit.dev/spec/07?tab=tools#top',
    });
    expect(parseAddress('example.com:8443/app')).toEqual({
      ok: true,
      url: 'https://example.com:8443/app',
    });
  });

  it('parses bare ports into http://localhost:<port> with localhostPort', () => {
    expect(parseAddress('5173')).toEqual({
      ok: true,
      url: 'http://localhost:5173/',
      localhostPort: 5173,
    });
    expect(parseAddress(':3000')).toEqual({
      ok: true,
      url: 'http://localhost:3000/',
      localhostPort: 3000,
    });
    expect(parseAddress(':5173/app?debug=1#main')).toEqual({
      ok: true,
      url: 'http://localhost:5173/app?debug=1#main',
      localhostPort: 5173,
    });
    expect(parseAddress('8080/api')).toEqual({
      ok: true,
      url: 'http://localhost:8080/api',
      localhostPort: 8080,
    });
  });

  it('detects loopback hosts with and without schemes', () => {
    expect(parseAddress('localhost:5173')).toEqual({
      ok: true,
      url: 'http://localhost:5173/',
      localhostPort: 5173,
    });
    expect(parseAddress('localhost')).toEqual({
      ok: true,
      url: 'http://localhost/',
      localhostPort: 80,
    });
    expect(parseAddress('https://localhost/secure')).toEqual({
      ok: true,
      url: 'https://localhost/secure',
      localhostPort: 443,
    });
    expect(parseAddress('127.0.0.1:4173/preview')).toEqual({
      ok: true,
      url: 'http://127.0.0.1:4173/preview',
      localhostPort: 4173,
    });
    expect(parseAddress('[::1]:3000/test')).toEqual({
      ok: true,
      url: 'http://[::1]:3000/test',
      localhostPort: 3000,
    });
  });

  it('parses non-loopback IPv4 addresses as http without localhostPort', () => {
    expect(parseAddress('192.168.1.25:3000/status')).toEqual({
      ok: true,
      url: 'http://192.168.1.25:3000/status',
    });
  });

  it('rejects empty, unsupported schemes, invalid ports, spaces, and app hosts', () => {
    for (const bad of [
      '',
      '   ',
      'hello world',
      'justaword',
      '0',
      ':0',
      '65536',
      ':70000',
      'http://localhost:0/',
      'localhost:99999',
      '999.0.0.1:8080',
      'javascript:alert(1)',
      'data:text/html,<h1>x</h1>',
      'file:///etc/passwd',
      'ftp://example.com/file',
      'about:blank',
      'kumikit-app://localhost/index.html',
      'http://kumikit-app.localhost/index.html',
      'http://kumikit-plugin.localhost/p/index.html',
      'https://sub.tauri.localhost/',
      `https://example.com/${'a'.repeat(8200)}`,
    ]) {
      const res = parseAddress(bad);
      expect(res.ok, `expected "${bad.slice(0, 60)}" to fail`).toBe(false);
    }
  });
});

describe('applyPortProxy and toDisplayUrl', () => {
  it('rewrites host and port while keeping protocol, path, query, and hash', () => {
    expect(applyPortProxy('http://localhost:5173/app?a=1#h', 'http://127.0.0.1:53817/')).toBe(
      'http://127.0.0.1:53817/app?a=1#h',
    );
    expect(applyPortProxy('https://localhost:8443/secure', 'http://127.0.0.1:53817/')).toBe(
      'https://127.0.0.1:53817/secure',
    );
  });

  it('maps proxied URLs back to logical host and leaves other hosts untouched', () => {
    const mapping = { proxyUrl: 'http://127.0.0.1:53817/', logicalHost: 'localhost:5173' };
    expect(toDisplayUrl('http://127.0.0.1:53817/next?x=2', mapping)).toBe('http://localhost:5173/next?x=2');
    expect(toDisplayUrl('https://example.com/other', mapping)).toBe('https://example.com/other');
  });

  it('derives short titles from URLs', () => {
    expect(titleFromUrl('http://localhost:5173/app')).toBe('localhost:5173');
    expect(titleFromUrl('https://docs.kumikit.dev/spec')).toBe('docs.kumikit.dev');
    expect(titleFromUrl('not-a-url')).toBe('Browser');
  });
});
