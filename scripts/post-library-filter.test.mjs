import test from 'node:test';
import assert from 'node:assert/strict';
import {handlePostReview} from '../supabase/functions/review-dashboard-api/post-review.ts';

const firstDraft = '11111111-1111-4111-8111-111111111111';
const secondDraft = '22222222-2222-4222-8222-222222222222';
const firstPost = '33333333-3333-4333-8333-333333333333';
const secondPost = '44444444-4444-4444-8444-444444444444';

function database() {
  const rows = [
    {id:firstPost,draft_id:firstDraft,storage_bucket:'test',storage_path:'one.jpg'},
    {id:secondPost,draft_id:secondDraft,storage_bucket:'test',storage_path:'two.jpg'},
  ];
  return {
    rpc:async () => ({error:null}),
    storage:{from:() => ({createSignedUrl:async () => ({data:{signedUrl:'https://example.test/photo.jpg'}})})},
    from(table) {
      const filters = [];
      let start = 0, end = Infinity;
      const query = {
        select:() => query,
        order:() => query,
        limit:() => query,
        range(first,last) {start=first;end=last;return query;},
        eq(field,value) {filters.push([field,value]);return query;},
        then(resolve) {
          const data = table === 'caption_post_library'
            ? rows.filter(row => filters.every(([field,value]) => row[field]===value)).slice(start,end+1)
            : [];
          return Promise.resolve({data,error:null}).then(resolve);
        },
      };
      return query;
    },
  };
}

async function library(query) {
  return handlePostReview(new Request('https://example.test/?'+new URLSearchParams(query)), 'post-library', database(), {id:'test-session'});
}

test('caption detail only receives photo pairs belonging to its draft', async () => {
  const result = await library({draft_id:firstDraft});
  assert.equal(result.status,200);
  assert.deepEqual(result.body.items.map(item=>item.id),[firstPost]);
  assert.equal(result.body.items[0].storage_path,undefined);
});

test('a post deep link cannot pull another draft into the open caption', async () => {
  const mismatch = await library({draft_id:firstDraft,id:secondPost});
  assert.deepEqual(mismatch.body.items,[]);
  const match = await library({draft_id:firstDraft,id:firstPost});
  assert.equal(match.body.items[0].id,firstPost);
});

test('invalid draft filters fail and the original unfiltered library still works', async () => {
  assert.equal((await library({draft_id:'invalid'})).status,400);
  assert.equal((await library({})).body.items.length,2);
  assert.equal((await library({offset:'1'})).body.items[0].id,secondPost);
});
