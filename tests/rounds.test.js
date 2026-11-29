'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');
const { loadAnalyzer, BANNER_START, BANNER_END } = require('./lib/page');
const A = loadAnalyzer();
const plain = x => JSON.parse(JSON.stringify(x));
const review = 'Comments: C7: Fix the legend.\r\nQuestions:\r\n- How many seeds did you use?';
const answer = '**C7.** Corrected.\n\n**Q1.** Five.';
const reply = 'Thank you. Could you report peak memory?';
const second = 'Rating: I still have a concern.';
const post = (text, box, at = 1) => ({ at, text, review: A.reviewFingerprint(box) });
const states = r => plain(r.status.map(c => c.status));
const corpus = 'E:/Tools/rebuttal bench/reviews/2026-11-29/replies-corpus/replies.jsonl';

test('a cut fingerprints nonblank UTF-16 units and must still end a line', () => {
  assert.deepEqual(plain(A.reviewFingerprint(' he\tl\r\nlo ')), { n: 5, h: '4f9f2cab' });
  const cut = A.reviewFingerprint(review);
  for (const original of [review, review.replace(/\r\n/g, '\n\n'), review.replaceAll(' ', '\u00a0'), review + ' \t']) {
    assert.equal(A.matchReviewCut(original + '\r\n\r\n' + reply, cut), original.length);
  }
  for (const changed of [review.replace('legend', 'legends'), review + ' ' + reply, review.slice(0, -1)]) {
    assert.equal(A.matchReviewCut(changed, cut), -1);
  }
  assert.equal(A.reviewFingerprint(' \n'), null);
  for (const bad of [null, {}, { n: -1 }, { n: '5', h: '4f9f2cab' }]) assert.equal(A.matchReviewCut('hello', bad), -1);
});

test('propose a line before the blank only in the last non-point field with a value', () => {
  for (const last of ['Confidence: 4', 'Confidence:\r\n4', 'Rating:   \r\n\r\n6']) {
    const prefix = review + '\r\n' + last;
    const box = prefix + '\r\n \t\r\n\r\n' + reply;
    assert.deepEqual(plain(A.proposeReviewCut(box)), { end: prefix.length, reply: box.indexOf(reply) });
  }
  for (const s of [review, review + '\n\n' + reply, 'Rating:\n\n' + reply, 'Rating: 4\nNo break',
    'Confidence: 4\n\nQuestions:\n- What next?']) assert.equal(A.proposeReviewCut(s), null);
});

test('propose at a forum header, at any round, and never above the previous cut', () => {
  const head = (text) => 'Official Comment by Reviewer ab12\n27 Nov 2026, 09:14\nComment:\n' + text;
  // A reply copied with its header: the cut ends the review's last line.
  const one = review + '\n\n' + head(reply);
  assert.deepEqual(plain(A.proposeReviewCut(one)), { end: review.length, reply: one.indexOf('Official Comment') });
  // Round 3: post 1's cut ends the review; post 2 is offered the second header, not the first.
  const two = one + '\n\n' + head('Still unclear.');
  const second = two.lastIndexOf('Official Comment');
  assert.deepEqual(plain(A.proposeReviewCut(two, review.length)), { end: one.length, reply: second });
  // Below a cut there is no last-field rule: a bare second reply gets no proposal.
  const bare = review + '\nConfidence: 4\n\n' + reply + '\n\nA second, bare reply.';
  const cut1 = bare.indexOf(reply) - 2;
  assert.ok(A.proposeReviewCut(bare));
  assert.equal(A.proposeReviewCut(bare, cut1), null);
  // A header right at the previous cut, with nothing between, is that round's own start.
  assert.equal(A.proposeReviewCut(one, review.length), null);
});

test('reply points own every word once, even field names, labels, list markers and quoted lines', () => {
  const body = 'Summary: unfinished.\r\nRecommendation: lower.\r\n\r\n1. Timing:\r\n> quoted evidence\r\n2. Memory?\r\n\r\nW2: Could you repeat it?\r\n\r\nRating: 6';
  for (const header of ['', 'Comment: ', 'Title: My reply\r\nComment:\r\n', 'Title:\r\nRebuttal\r\n\r\nComment:\r\n']) {
    const src = header + body;
    const points = A.replyPoints(src);
    assert.equal(points.length, 6);
    assert.deepEqual(plain(points.map(p => p.text)), ['Summary: unfinished.', 'Recommendation: lower.',
      '1. Timing:\r\n> quoted evidence', '2. Memory?', 'W2: Could you repeat it?', 'Rating: 6']);
    checkRoundTrip(src, body, points);
  }
  assert.equal(A.replyPoints('Title: a real concern')[0].text, 'Title: a real concern');
});

function checkRoundTrip(source, body, points) {
  const words = s => s.match(/[\p{L}\p{N}]+/gu) || [];
  let end = 0;
  for (const p of points) {
    assert.ok(p.start >= end);
    assert.equal(p.text, source.slice(p.start, p.end));
    end = p.end;
  }
  assert.deepEqual(Array.from(points).flatMap(p => words(p.text)), words(body));
}
test('all 111 archived replies retain every word in source order', {
  skip: fs.existsSync(corpus) ? false : 'The local reviewer follow-up corpus is absent'
}, () => {
  const rows = fs.readFileSync(corpus, 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(rows.length, 111);
  for (const { reply_bare: text, reply_with_header: form } of rows) {
    checkRoundTrip(text, text, A.replyPoints(text));
    const body = form.indexOf('\nComment:\n') + '\nComment:\n'.length;
    assert.ok(body >= '\nComment:\n'.length);
    checkRoundTrip(form, form.slice(body), A.replyPoints(form).filter(p => p.start >= body));
  }
});

test('segments use distinct ordered offsets, while an unplaced post blocks its own and later credit', () => {
  const firstBox = review + '\n\n' + reply, box = firstBox + '\n\n' + second;
  const first = post(answer, review), follow = post('> Could you report peak memory?', firstBox, 2);
  const duplicate = post('A further note.', firstBox, 3);
  const r = A.reviewProgress(box, 'Our follow-up.', [first, follow, duplicate]);
  assert.deepEqual(plain(r.cuts), [review.length, firstBox.length]);
  assert.deepEqual(plain(r.points.map(p => [p.label, p.field])), [
    ['C7', 'Comments'], ['Q1', 'Questions'], ['C8', 'Reply 1'], ['C9', 'Reply 2']]);
  for (const p of r.points) assert.equal(p.text, box.slice(p.start, p.end));
  assert.deepEqual(states(r), ['posted', 'posted', 'posted', 'missing']);
  assert.deepEqual(plain(r.status.slice(0, 3).map(c => c.post)), [0, 0, 1]);
  const missing = { at: 2, text: answer };
  assert.deepEqual(states(A.reviewProgress(box, '', [first, missing, follow])), ['posted', 'posted', 'missing', 'missing']);
  const mixed = A.reviewProgress(box, '', [missing, follow]);
  assert.equal(mixed.unplaced, 0);
  assert.ok(states(mixed).every(s => s === 'missing'));
});

test('draft, post, skip and missing take precedence, with short sentence quotes only inside a quote', () => {
  const box = review + '\n\n' + reply;
  const posts = [post(answer, review)];
  const points = A.reviewProgress(box, '', posts).points;
  const keys = plain(points.map(A.skipKey));
  assert.deepEqual(states(A.reviewProgress(box, '**Q1.** Five.\n\n**C8.** Thank you.', posts, keys)), ['posted', 'labelled', 'skipped']);
  assert.deepEqual(states(A.reviewProgress(box, '> Thank you.', posts, keys)), ['posted', 'posted', 'quoted']);
  assert.equal(A.skipKey({ text: '**MiSSing** >  words' }), A.skipKey({ text: 'missing\nwords' }));
  assert.notEqual(A.skipKey({ text: 'missing word' }), A.skipKey({ text: 'missing words' }));
  for (const quotes of [true, false]) {
    const c = A.reviewProgress(box, '', posts);
    const skeleton = plain(A.reviewSkeleton(c.points, c.status, quotes));
    assert.deepEqual(skeleton, ['> ' + reply]);
    assert.deepEqual(states(A.reviewProgress(box, skeleton[0], posts)), ['posted', 'posted', 'quoted']);
    assert.deepEqual(plain(A.reviewSkeleton(c.points, A.reviewProgress(box, '', posts, keys).status, quotes)), []);
  }
});

test('reply numbers follow even a reviewer-supplied C label beyond exact Number arithmetic', () => {
  const original = 'Comments:\nC9999999999999999: Fix the key.';
  const result = A.reviewProgress(original + '\n\nFirst.\n\nSecond.', '', [post('Answered.', original)]);
  assert.deepEqual(plain(result.points.map(p => p.label)), ['C9999999999999999', 'C10000000000000000', 'C10000000000000001']);
});

test('an old quote of a review point repeated in a reply does not quote its new concern', () => {
  const question = 'How many seeds did you use in the main experiments of Table 2?';
  const box = 'Questions: ' + question;
  const draft = '> ' + question;
  const complete = box + '\n\n' + question + ' The caption says three. Which number is right?';
  const posts = [post(draft, box)];
  assert.deepEqual(states(A.reviewProgress(complete, draft, posts)), ['quoted', 'missing']);
  assert.deepEqual(states(A.reviewProgress(complete, '> Which number is right?', posts)), ['posted', 'quoted']);
});

test('a numbered reply is quoted by its sentence, never by the list number alone', () => {
  const points = A.replyPoints('1. Please measure peak memory.');
  assert.equal(A.reviewCoverage(points, '> 1. An unrelated question.')[0].status, 'missing');
  assert.equal(A.reviewCoverage(points, '> Please measure peak memory.')[0].status, 'quoted');
});

test('an original review point keeps its skip after renumbering but loses it when its words change', () => {
  const points = A.reviewPoints('Questions:\n- Which unit?').points;
  const skipped = [A.skipKey(points[0])];
  const box = 'Questions:\n- What split?\n- Which unit?';
  assert.deepEqual(states(A.reviewProgress(box, '', [], skipped)), ['missing', 'skipped']);
  assert.deepEqual(states(A.reviewProgress(box + ' Seconds?', '', [], skipped)), ['missing', 'missing']);
});

test('unplaced posts leave an unresolved boundary even if the draft still labels every original point', () => {
  const box = review + '\nConfidence: 4\n\n' + reply;
  const opts = { review: box, posts: [{ at: 1, text: answer }] };
  const r = A.draftReadiness(answer + '\n\nThank you.', opts);
  assert.deepEqual(plain(r.coverage), { covered: 2, total: 2, unplaced: 1 });
  assert.equal(r.ready, false);
  assert.equal(A.draftReadiness(answer, { review }).ready, true);
});

test('removing or editing an earlier post invalidates its cached evidence while the newest stays unchanged', () => {
  const cache = {}, first = post(answer, review), box = review + '\n\n' + reply;
  const later = post('> Could you report peak memory?', box, 2);
  const progress = posts => A.reviewProgress(box, '', posts, [], cache);
  assert.deepEqual(states(progress([first, later])), ['posted', 'posted', 'posted']);
  assert.deepEqual(states(progress([{ ...first, text: 'Thank you.' }, later])), ['missing', 'missing', 'posted']);
  const unplaced = [{ ...first, review: null }, later];
  assert.deepEqual(states(progress(unplaced)), states(A.reviewProgress(box, '', unplaced)));
  assert.deepEqual(states(progress([first])), ['posted', 'posted', 'missing']);
});

test('3.15 folded and dropped replies stay open until quoted or skipped, and a cleared draft stays empty', () => {
  for (const base of [review, review + '\nConfidence: 4']) {
    const opts = { review: base + '\n\n' + reply, posts: [post(answer, base)] };
    const p = A.reviewProgress(opts.review, '', opts.posts).points.at(-1);
    assert.equal(A.draftReadiness('Thanks for the clarification.', opts).ready, false);
    assert.equal(A.draftReadiness('> Could you report peak memory?', opts).ready, true);
    opts.skipped = [A.skipKey(p)];
    assert.equal(A.draftReadiness('A follow-up.', opts).ready, true);
    assert.equal(A.draftReadiness(' \n ', opts).ready, false);
    assert.deepEqual(plain(A.draftReadiness('A follow-up.', opts).coverage), { total: 3, covered: 3, skipped: 1 });
  }
});

test('coverage bytes match the released 3.15 page without posts and skips', () => {
  const html = execFileSync('git', ['show', 'v3.15.0:rebuttal-bench.html'], { encoding: 'utf8', maxBuffer: 4e6 });
  const old = vm.createContext({ window: { marked: require('marked').marked } });
  vm.runInContext(html.slice(html.indexOf(BANNER_START), html.indexOf(BANNER_END)), old);
  for (const box of ['', review, 'Questions:\n- Why?\n- Why not?\n\nRating: 3', 'Weaknesses:\n- The estimate is unstable.']) {
    for (const draft of ['', answer, '> Why?', '> The estimate is unstable.', '> Fix the legend.\r\n\r\n**Q1.** Five.']) {
      assert.equal(JSON.stringify(A.reviewProgress(box, draft, [], []).status),
        JSON.stringify(old.reviewCoverage(old.reviewPoints(box).points, draft)));
    }
  }
  const draft = [{ name: 'Reviewer', text: 'Updated.', posted: [{ text: 'Sent.', at: 1 }] }];
  assert.equal(A.draftsFile(draft, 0), old.draftsFile(draft, 0));
});

test('post fields survive local writes and backup round trips, with cuts private to the browser', () => {
  const p = { ...plain(post('First\r\npost', review)), future: { data: [3, 1] } };
  const ps = A.parsePosted(A.serializePosted([p]));
  assert.deepEqual(plain(ps), [p]);
  const draft = [{ name: 'Reply', text: 'Edited.', posted: ps }];
  const backup = A.draftsFile(draft, 0);
  assert.ok(!Object.hasOwn(JSON.parse(backup).drafts[0].posted[0], 'review'));
  assert.deepEqual(plain(A.readDraftsFile(backup, 'drafts.json').drafts[0].posted), [
    { at: 1, text: 'First\npost', future: p.future }]);
  assert.deepEqual(plain(ps), [p]);
});
