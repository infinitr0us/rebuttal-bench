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
  for (const s of [review, review + '\n\n' + reply, 'Rating:\n\n' + reply,
    'Confidence: 4\n\nQuestions:\n- What next?']) assert.equal(A.proposeReviewCut(s), null);
});

test('a score is one line: what follows it starts the reply, blank line or not (codex-recheck-316 R1)', () => {
  for (const last of ['Confidence: 4: You are confident in your assessment.', 'Confidence:\n4', 'Code Of Conduct: Yes', 'Rating: 4']) {
    const prefix = review + '\n' + last;
    for (const gap of ['\n', '\n\n']) {
      const box = prefix + gap + reply + '\n\nThanks for your help.';
      assert.deepEqual(plain(A.proposeReviewCut(box)), { end: prefix.length, reply: box.indexOf(reply) }, last + JSON.stringify(gap));
    }
  }
  // Near misses: a text-valued field runs on without a blank line, and one more field is no reply.
  assert.equal(A.proposeReviewCut(review + '\nFinal Justification: The rebuttal helped.\nIt addressed my concerns.'), null);
  assert.equal(A.proposeReviewCut(review + '\nRating: 4\nConfidence: 3'), null);
  // A text field in paragraphs with the form going on below is the review's (a real ICLR review).
  const ethics = review + '\nFlag For Ethics Review: Yes, Potentially harmful insights\nDetails Of Ethics Concerns:\n' +
    'Reliability:\n\nLack of Human Oversight: no expert checks the ideas.\n\nRating: 3: reject\nConfidence: 5: certain\nCode Of Conduct: Yes';
  assert.equal(A.proposeReviewCut(ethics), null);
  assert.equal(plain(A.proposeReviewCut(ethics + '\n' + reply)).reply, (ethics + '\n' + reply).indexOf(reply));
  // With a post, the question after a single Enter is a point of its own, never dropped.
  const box = review + '\nConfidence: 4\nCould you also report peak GPU memory?\n\nThanks for your help.';
  const r = A.reviewProgress(box, '**C7.** Fixed.\n\n**Q1.** Five.', [post(answer, review + '\nConfidence: 4')], []);
  assert.ok(plain(r.points).some((p) => /peak GPU memory/.test(p.text) && p.reply));
});

test('a comment form after the review starts the reply, its title kept (codex-recheck-316 R2)', () => {
  const form = 'Title:\nCould you also report peak GPU memory?\nComment:\nThank you for the update.';
  const second = 'Official Comment by Reviewer ab12\n27 Nov 2026, 09:14\nComment:\nMy score is unchanged.';
  const box = review + '\nConfidence: 4\n\n' + form + '\n\n' + second;
  const p = plain(A.proposeReviewCut(box));
  assert.equal(p.reply, box.indexOf('Title:'));
  const r = A.reviewProgress(box, 'Thank you.', [post(answer, review + '\nConfidence: 4')], []);
  assert.ok(plain(r.points).some((q) => /peak GPU memory/.test(q.text)));
  // Without an administrative field before it, Comment stays a field of the review.
  assert.equal(A.proposeReviewCut('Questions:\n- Why?\nComment:\nA remark.'), null);
});

test('a reply point is quoted only by a whole sentence, compared exactly (codex-recheck-316 R4, R5)', () => {
  const two = [{ text: 'What is the accuracy on `test_set`?', reply: true, label: 'C1' },
    { text: 'What is the accuracy on `testset`?', reply: true, label: 'C2' }];
  const cov = plain(A.reviewCoverage(two, '> What is the accuracy on `test_set`?\n\nIt is 91%.')).map((c) => c.status);
  assert.deepEqual(cov, ['quoted', 'missing']);
  const mem = [{ text: 'Could you report the peak GPU memory for the inference configuration?', reply: true, label: 'C1' }];
  assert.equal(plain(A.reviewCoverage(mem, '> Could you report the peak GPU memory for the training configuration?\n\n12 GB.'))[0].status, 'missing');
  assert.equal(plain(A.reviewCoverage(mem, '> Could you report the peak GPU memory for the inference configuration?\n\n4 GB.'))[0].status, 'quoted');
  // Emphasis at a word's edge is no difference.
  const em = [{ text: '_Why_ was the weight not tuned?', reply: true, label: 'C1' }];
  assert.equal(plain(A.reviewCoverage(em, '> _Why_ was the weight not tuned?'))[0].status, 'quoted');
  assert.equal(plain(A.reviewCoverage(em, '> **_Why_** was the weight not tuned?'))[0].status, 'quoted');
});

test('reply quotes: a literal star, an abbreviation, a shared sentence (codex-confirm-316 cases 2 and 4)', () => {
  const tie = [{ text: 'What is the worst-group accuracy of TIE?', reply: true, label: 'C1' },
    { text: 'What is the worst-group accuracy of TIE*?', reply: true, label: 'C2' }];
  assert.deepEqual(plain(A.reviewCoverage(tie, '> What is the worst-group accuracy of TIE?\n\n79%.')).map((c) => c.status), ['quoted', 'missing']);
  assert.deepEqual(plain(A.reviewCoverage(tie, '> What is the worst-group accuracy of TIE*?\n\n81%.')).map((c) => c.status), ['missing', 'quoted']);
  // "et al." does not end a sentence, and a fragment of three words is no evidence.
  assert.deepEqual(plain(A.replySentences('The novelty relative to Jenner et al. is limited. Please clarify.')),
    ['The novelty relative to Jenner et al. is limited.', 'Please clarify.']);
  const two = [{ text: 'The novelty relative to Jenner et al. is limited.', reply: true, label: 'C1' },
    { text: 'Branching was studied before. See Jenner et al.', reply: true, label: 'C2' }];
  assert.deepEqual(plain(A.reviewCoverage(two, '> Branching was studied before. See Jenner et al.\n\nWe add a comparison.')).map((c) => c.status),
    ['missing', 'quoted']);
  // A sentence two reply points share answers neither; each is still quoted by its own sentence.
  const shared = [{ text: 'Thanks for the reply to my question. Why is the loss weighted?', reply: true, label: 'C1' },
    { text: 'Thanks for the reply to my question. Why is the step size fixed?', reply: true, label: 'C2' }];
  assert.deepEqual(plain(A.reviewCoverage(shared, '> Thanks for the reply to my question.')).map((c) => c.status), ['missing', 'missing']);
  assert.deepEqual(plain(A.reviewCoverage(shared, '> Why is the loss weighted?')).map((c) => c.status), ['quoted', 'missing']);
});

test('a second reply pasted as a form never moves the review end (codex-confirm-316 case 1)', () => {
  const form1 = 'Title:\nConcerns about ethics\nComment:\nThe dataset raises consent issues.';
  const form2 = 'Comment:\nThank you, I keep my score.';
  const box = review + '\nConfidence: 4\n\n' + form1 + '\n\n' + form2;
  assert.equal(plain(A.proposeReviewCut(box)).reply, box.indexOf('Title:'));
  const r = A.reviewProgress(box, 'Thank you.', [post(answer, review + '\nConfidence: 4')], []);
  assert.ok(plain(r.points).some((p) => /Concerns about ethics/.test(p.text)));
  assert.ok(plain(r.points).some((p) => /consent issues/.test(p.text)));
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
    const title = header.includes('My reply') ? ['My reply'] : header.includes('Rebuttal') ? ['Rebuttal'] : [];
    assert.deepEqual(plain(points.map(p => p.text)), [...title, 'Summary: unfinished.', 'Recommendation: lower.',
      '1. Timing:\r\n> quoted evidence', '2. Memory?', 'W2: Could you repeat it?', 'Rating: 6']);
    checkRoundTrip(src, [...title, body].join('\n'), points);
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
  // A quoted courtesy of three words or fewer answers no point that also asks something (codex-confirm-316).
  assert.deepEqual(states(A.reviewProgress(box, '> Thank you.', posts)), ['posted', 'posted', 'missing']);
  assert.deepEqual(states(A.reviewProgress(box, '> Could you report peak memory?', posts, keys)), ['posted', 'posted', 'quoted']);
  assert.equal(A.skipKey({ text: '**MiSSing** >  words' }), A.skipKey({ text: '**missing**\n>\twords' }));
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
  assert.deepEqual(plain(r.coverage), { covered: 2, total: 3, unplaced: 1 });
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

test('a recorded post exposes the administrative tail even when an earlier post is removed', () => {
  const base = review + '\r\nConfidence: 4';
  const question = 'Could you also report peak GPU memory?';
  const box = base + '\r\n\r\n' + question;
  const early = post(answer, base), late = post(answer + '\nWe used different seeds.', box, 2);
  const cache = {};
  for (const posts of [[early, late], [late], [{ text: answer, at: 1 }], []]) {
    const p = A.reviewProgress(box, late.text, posts, [], cache);
    if (!posts.length) {
      assert.deepEqual(states(p), ['labelled', 'labelled']);
      continue;
    }
    const last = p.points.at(-1);
    assert.equal(last.text, box.slice(last.start, last.end));
    assert.deepEqual([last.field, last.label, last.text], [posts.length === 2 ? 'Reply 1' : 'After the review', 'C8', question]);
    assert.equal(p.status.at(-1).status, 'missing');
    assert.equal(A.draftReadiness('Thank you.', { review: box, posts }).ready, false);
    assert.equal(A.reviewProgress(box, A.reviewQuote(last), posts).status.at(-1).status, 'quoted');
    assert.equal(A.reviewProgress(box, '', posts, [A.skipKey(last)]).status.at(-1).status, 'skipped');
  }
  const final = review + '\nFinal Justification:\nAn initial paragraph.\n\nA further justification.';
  assert.equal(A.reviewProgress(final, '', []).points.length, 2);
  assert.equal(A.reviewProgress(final, '', [post(answer, final)]).points.at(-1).field, 'After the review');
});

test('the first reply precedes a later Summary, Rating or forum header', () => {
  const base = 'Summary:\nA first paragraph.\n\nA second paragraph.\nQuestions:\n- How many seeds?\nConfidence: 4';
  const ask = 'The proof is incomplete.';
  for (const later of ['Summary:\nUnchanged.\n\nPlease reply.', 'Rating: 4\n\nPlease reply.',
    '### Questions\nA follow-up.\n\n### Summary\nUnchanged.\n\nMore detail.',
    'Official Comment by Reviewer ab12\n29 Nov 2026, 09:14\nComment:\nI keep my score.']) {
    const box = base + '\n\n' + ask + '\n\n' + later;
    const proposed = A.proposeReviewCut(box);
    assert.deepEqual(plain(proposed), { end: base.length, reply: base.length + 2 });
    for (const end of [proposed.end, box.length]) {
      const r = A.reviewProgress(box, 'Thank you.', [post('**Q1.** Five.', box.slice(0, end))]);
      assert.equal(r.points[1].text, ask);
      assert.equal(r.status[1].status, 'missing');
    }
  }
  assert.equal(A.proposeReviewCut(base), null);
  assert.equal(A.proposeReviewCut(base + '\n\nQuestions:\n- What about the variance?'), null);
  assert.equal(A.proposeReviewCut('Questions:\nClarity: the notation is unclear.\n\nWhat does n represent?'), null);
});

test('reply evidence must lie wholly inside a blockquote of the draft or the post', () => {
  const greeting = 'Thank you for the clarifications.';
  const ask = 'Could you specify the number of optimizer steps?';
  const p = A.replyPoints(greeting + ' ' + ask);
  for (const draft of [greeting, '**C1.** ' + greeting, '> Thank you for\n\nthe clarifications.',
    '> Thank you for\n\nthe\n\n> clarifications.']) {
    assert.equal(A.reviewCoverage(p, draft)[0].status, 'missing');
  }
  const draft = greeting + '\n\n> Thank you for\n> the clarifications.';
  const found = A.reviewCoverage(p, draft)[0];
  assert.equal(found.status, 'quoted');
  assert.equal(found.start, draft.indexOf('Thank', greeting.length));
  assert.equal(A.reviewCoverage(p, '> ' + ask)[0].status, 'quoted');
  assert.equal(A.reviewCoverage(A.reviewPoints('Questions: ' + ask).points, ask)[0].status, 'quoted');
  const box = review + '\nConfidence: 4\n\n' + greeting + ' ' + ask;
  assert.equal(A.reviewProgress(box, '', [post(greeting, box)]).status.at(-1).status, 'missing');
  assert.equal(A.reviewProgress(box, '', [post('> ' + ask, box)]).status.at(-1).status, 'posted');
});

test('a posted draft cannot reuse a quote of the second sentence below its newest cut', () => {
  const sentence = 'How many seeds did you use in the main experiments?';
  const base = 'Questions:\n- The training setup is unclear. ' + sentence + '\nConfidence: 4';
  const text = '**Q1.** Five.\n\n> ' + sentence;
  const posts = [post(text, base)];
  const box = base + '\n\n' + sentence + ' Table 2 lists three. Which of the two is right?';
  assert.equal(A.reviewProgress(box, '\r\n' + text.replace(/\n/g, '\r\n'), posts).status.at(-1).status, 'missing');
  assert.equal(A.reviewProgress(box, '> Which of the two is right?', posts).status.at(-1).status, 'quoted');
});

test('skip keys preserve identifier punctuation, Markdown marks and quote signs', () => {
  const p = { text: 'What is the accuracy on `test_set`?' };
  const key = A.skipKey(p);
  for (const other of [p.text.replace('_', ''), p.text.replaceAll('`', ''), '> ' + p.text]) {
    assert.notEqual(A.skipKey({ text: other }), key);
  }
  const base = 'Questions:\n- ' + p.text;
  const box = base + '\n\n' + p.text.replace('_', '');
  assert.deepEqual(states(A.reviewProgress(box, '', [post('A clarification.', base)], [key])), ['skipped', 'missing']);
  assert.equal(A.skipKey({ text: p.text.toUpperCase().replace(' ', '\r\n  ') }), key);
});

test('a completed list sentence can be followed by a new unindented reply on the next line', () => {
  const item = '1. Please give the throughput.', ask = 'Could you also report peak GPU memory?';
  const split = A.replyPoints(item + '\n' + ask);
  assert.deepEqual(plain(split.map(p => p.text)), [item, ask]);
  assert.deepEqual(plain(A.reviewCoverage(split, '> Please give the throughput.').map(c => c.status)), ['quoted', 'missing']);
  for (const near of [item + '\n  ' + ask, item.slice(0, -1) + '\n' + ask, item + '\n> still part of the quotation']) {
    assert.equal(A.replyPoints(near).length, 1);
  }
});

test('a form title is a point and only the forum byline and date disappear', () => {
  const header = 'Official Comment by Reviewer ab12\r\n23 Nov 2024, 15:56';
  const title = 'What is the peak memory?', body = 'Thank you for the update.';
  const form = header + '\r\nTitle:\r\n' + title + '\r\n\r\nComment: ' + body;
  const points = A.replyPoints(form);
  checkRoundTrip(form, title + '\n' + body, points);
  assert.deepEqual(plain(points.map(p => p.text)), [title, body]);
  const wrapped = 'Title: What is the peak memory?\nPlease give units.\nComment:\n' + body;
  assert.deepEqual(plain(A.replyPoints(wrapped).map(p => p.text)), [title + '\nPlease give units.', body]);
  const box = review + '\n\n' + form;
  assert.deepEqual(states(A.reviewProgress(box, answer, [post(answer, review)], [A.skipKey(points[1])])).slice(-2), ['missing', 'skipped']);
  const two = body + '\n' + header + '\r\nComment: ' + title;
  assert.deepEqual(plain(A.replyPoints(two).map(p => p.text)), [body, title]);
  for (const near of [header.replace('ab12', 'ab12 explains this'), header.replace('Nov', 'pages'),
    header.replace('15:56', '15:56 was the deadline')]) {
    checkRoundTrip(near, near, A.replyPoints(near));
  }
});

test('punctuation-only lines belong to adjacent text and leave every point quotable', () => {
  for (const sep of ['***', '___', '```', '>']) {
    for (const src of [sep + '\r\n\r\nFirst concern?', 'First concern?\n\n' + sep + '\n\nNext concern?',
      '> A substantive quotation.\n' + sep + '\nCould you repeat it?']) {
      const points = A.replyPoints(src);
      checkRoundTrip(src, src, points);
      assert.ok(points.some(p => p.text.includes(sep)));
      assert.ok(points.every(p => /concern|quotation|repeat/.test(p.text)));
      for (const [i,p] of points.entries()) assert.equal(A.reviewCoverage(points, A.reviewQuote(p))[i].status, 'quoted');
    }
    assert.equal(A.replyPoints(sep).length, 0);
  }
  assert.equal(A.replyPoints('***\n\n精度？').length, 1);
});
