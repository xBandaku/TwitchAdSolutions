import assert from 'node:assert/strict';
import { test } from 'node:test';
import { neutralizeFetchAds } from '../src/core/fetch-ads.ts';

const single = {
    data: { fetchAds: { ads: [{ id: '1' }], error: null, __typename: 'FetchAdsPayload' } }
};

test('neutralizes a single FetchAds HTTP 200 JSON object', () => {
    const rewritten = neutralizeFetchAds(200, 'application/json', JSON.stringify(single));
    assert.ok(rewritten);
    const parsed = JSON.parse(rewritten);
    assert.equal(parsed.data.fetchAds.ads, null);
    assert.equal(parsed.data.fetchAds.error, null);
    assert.equal(parsed.data.fetchAds.__typename, 'FetchAdsPayload');
});

test('neutralizes FetchAds entries inside a mixed batch and leaves other operations', () => {
    const batch = [
        single,
        { data: { currentUser: { id: '1' } } },
        { data: { fetchAds: { ads: [{ id: '2' }], __typename: 'FetchAdsPayload' } }, errors: [{ message: 'keep' }] }
    ];
    const rewritten = neutralizeFetchAds(200, 'application/json', JSON.stringify(batch));
    assert.ok(rewritten);
    const parsed = JSON.parse(rewritten);
    assert.equal(parsed[0].data.fetchAds.ads, null);
    assert.deepEqual(parsed[1], batch[1]);
    assert.equal(parsed[2].data.fetchAds.ads, null);
    assert.deepEqual(parsed[2].errors, [{ message: 'keep' }]);
});

test('leaves non-200, non-JSON and non-matching responses untouched', () => {
    assert.equal(neutralizeFetchAds(403, 'application/json', JSON.stringify(single)), null);
    assert.equal(neutralizeFetchAds(200, 'text/plain', 'not-json'), null);
    assert.equal(neutralizeFetchAds(200, 'application/json', '{'), null);
    assert.equal(neutralizeFetchAds(200, 'application/json', JSON.stringify({ data: { currentUser: {} } })), null);
});
