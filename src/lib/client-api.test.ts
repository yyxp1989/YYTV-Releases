import { afterEach, expect, it, vi } from 'vitest';
import { POST as login } from '@/app/api/auth/route';
import { guardRequest } from './api-guard';
import { api, onUnauthorized } from './client-api';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it('distinguishes temporary 503 responses from the server requiring password setup', async () => {
  vi.stubEnv('PASSWORD', '');
  vi.stubGlobal('window', new EventTarget());
  const unauthorized = vi.fn();
  const off = onUnauthorized(unauthorized);
  const request = new Request('http://localhost/api/detail');
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ error: '片源暂不可用' }, { status: 503 }))
    .mockResolvedValueOnce(guardRequest(request))
    .mockResolvedValueOnce(await login(request));
  vi.stubGlobal('fetch', fetch);
  try {
    await expect(api.status()).rejects.toMatchObject({ message: '片源暂不可用', status: 503 });
    expect(unauthorized).not.toHaveBeenCalled();
    await expect(api.status()).rejects.toMatchObject({ status: 503 });
    await expect(api.login('example')).rejects.toMatchObject({ status: 503 });
    expect(unauthorized).toHaveBeenCalledTimes(2);
    expect(unauthorized.mock.calls.map(([event]) => event.detail)).toEqual(['setup', 'setup']);
  } finally {
    off();
  }
});
