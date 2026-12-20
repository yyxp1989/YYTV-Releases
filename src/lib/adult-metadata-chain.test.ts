import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('./javdb-app-api', async importOriginal => {
  const actual = await importOriginal<typeof import('./javdb-app-api')>();
  return { ...actual, appLookupFilm: vi.fn() };
});

import { appLookupFilm, JavDbAppAuthError } from './javdb-app-api';
import { lookupAdultMetadata } from './adult-metadata-providers';
import { JavDbLoginRequiredError } from './javdb-session';
import type { AdultMetadataCandidate } from './adult-metadata';

const candidate: AdultMetadataCandidate = {
  id: 'javdb:SSIS-589', provider: 'javdb', number: 'SSIS-589', title: 'APP 命中',
};
const lookup = (chain: 'web' | 'app') =>
  lookupAdultMetadata({ section: 'movie', mode: 'auto', title: 'SSIS-589' }, new AbortController().signal, false, chain);

afterEach(() => vi.mocked(appLookupFilm).mockReset());

describe('自动补全链路', () => {
  it('APP-API 命中时直接采用，不进入网页链路', async () => {
    vi.mocked(appLookupFilm).mockResolvedValue(candidate);
    const result = await lookup('app');
    expect(result.matched).toEqual(candidate);
    expect(appLookupFilm).toHaveBeenCalledWith('SSIS-589', expect.anything());
  });

  it('APP-API 查不到时记为未匹配，不回落网页', async () => {
    vi.mocked(appLookupFilm).mockResolvedValue(undefined);
    const result = await lookup('app');
    expect(result.candidates).toEqual([]);
    expect(result.matched).toBeUndefined();
  });

  it('APP-API 未登录时提示登录，不回落网页', async () => {
    vi.mocked(appLookupFilm).mockRejectedValue(new JavDbAppAuthError('请登录'));
    await expect(lookup('app')).rejects.toBeInstanceOf(JavDbLoginRequiredError);
    expect(appLookupFilm).toHaveBeenCalled();
  });

  it('网页链路不调用 APP-API', async () => {
    await expect(lookup('web')).rejects.toBeInstanceOf(JavDbLoginRequiredError);
    expect(appLookupFilm).not.toHaveBeenCalled();
  });
});
