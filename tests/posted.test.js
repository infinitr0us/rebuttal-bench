'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadAnalyzer } = require('./lib/page');
const A = loadAnalyzer();

const plain = (v) => JSON.parse(JSON.stringify(v));

test('parsePosted handles garbage, drops bad entries, strips extra fields and sorts stably oldest first', () => {
  assert.equal(A.POSTS_MAX, 20);
  for (const bad of [null, undefined, '', '{bad', '[]', '{}', 42, true, { posts: 'nope' }, { posts: null }]) {
    assert.deepEqual(plain(A.parsePosted(bad)), []);
  }
  const mixed = {
    posts: [
      { at: 300, text: 'third', extra: 1 },
      { at: NaN, text: 'nan' },
      { at: Infinity, text: 'inf' },
      { at: '100', text: 'str-at' },
      { at: 100, text: 123 },
      null,
      { at: 200, text: 'second-a' },
      { at: 100, text: 'first' },
      { at: 200, text: 'second-b' },
    ],
  };
  const expected = [
    { at: 100, text: 'first' },
    { at: 200, text: 'second-a' },
    { at: 200, text: 'second-b' },
    { at: 300, text: 'third' },
  ];
  assert.deepEqual(plain(A.parsePosted(mixed)), expected);
  assert.deepEqual(plain(A.parsePosted(JSON.stringify(mixed))), expected);
});

test('serializePosted round trips through parsePosted and strips extra properties', () => {
  const posts = [
    { at: 1000, text: 'First post.', extra: 'drop' },
    { at: 2000, text: 'Second post.' },
  ];
  const json = A.serializePosted(posts);
  assert.equal(json, '{"posts":[{"at":1000,"text":"First post."},{"at":2000,"text":"Second post."}]}');
  assert.deepEqual(plain(A.parsePosted(json)), [
    { at: 1000, text: 'First post.' },
    { at: 2000, text: 'Second post.' },
  ]);
  assert.equal(A.serializePosted([]), '{"posts":[]}');
  assert.equal(A.serializePosted(null), '{"posts":[]}');
});

test('postedChanged compares trimmed draft text against the newest post', () => {
  assert.equal(A.postedChanged('Any text', []), false);
  assert.equal(A.postedChanged('Any text', null), false);
  const posts = [
    { at: 100, text: 'Round 1 text.' },
    { at: 200, text: 'Round 2 text.' },
  ];
  assert.equal(A.postedChanged('Round 2 text.', posts), false);
  assert.equal(A.postedChanged('  Round 2 text.\n\n', posts), false);
  assert.equal(A.postedChanged('Round 1 text.', posts), true);
  assert.equal(A.postedChanged('Round 2 text edited.', posts), true);
  assert.equal(A.postedChanged('', posts), true);
});

test('promiseKey collapses whitespace and trims', () => {
  assert.equal(A.promiseKey('  We will\n  add\tresults.  '), 'We will add results.');
  assert.equal(A.promiseKey(''), '');
  assert.equal(A.promiseKey(null), '');
});

test('postedPromises tracks kept, new, dropped and repeated commitments across posts', () => {
  const pKeep = 'We will release our code.';
  const pDrop1 = 'We will add the seed sweep to the appendix.';
  const pDrop2 = 'We will include the training scripts.';
  const pNew = 'We will report per-site results.';

  // Without posts: current rows all have posted: false, earlier is empty.
  const noPosts = plain(A.postedPromises(pKeep + ' ' + pNew, [], null));
  assert.deepEqual(noPosts.earlier, []);
  assert.deepEqual(
    noPosts.current.map((r) => [r.sentence, r.kind, r.posted]),
    [[pKeep, 'will', false], [pNew, 'will', false]]
  );

  // Across two posts:
  // Post 0 has pDrop1 and pDrop2.
  // Post 1 has pDrop2 (repeated -> newer post index 1) and pKeep (wrapped across lines -> matched by key).
  // Draft now has pKeep (posted: true) and pNew (posted: false); pDrop1 and pDrop2 are in earlier in post order.
  const posts = [
    { at: 100, text: pDrop1 + ' ' + pDrop2 },
    { at: 200, text: pDrop2 + ' We will\nrelease  our code.' },
  ];
  const draft = pKeep + ' ' + pNew;
  const res = plain(A.postedPromises(draft, posts, A.analyze(draft).spans));
  assert.deepEqual(
    res.current.map((r) => [r.sentence, r.kind, r.posted]),
    [[pKeep, 'will', true], [pNew, 'will', false]]
  );
  assert.deepEqual(
    res.earlier.map((r) => [r.sentence, r.kind, r.post]),
    [[pDrop1, 'will', 0], [pDrop2, 'will', 1]]
  );

  // Unknown draft text (null) still lists earlier rows from its posts.
  const unknown = plain(A.postedPromises(null, posts, null));
  assert.deepEqual(unknown.current, []);
  assert.equal(unknown.earlier.length, 3);
  assert.deepEqual(
    unknown.earlier.map((r) => [A.promiseKey(r.sentence), r.post]),
    [[pDrop1, 0], [pDrop2, 1], [pKeep, 1]]
  );

  // A memo of post rows gives the same answer and is reused for the next draft text.
  const memo = Object.create(null);
  assert.deepEqual(plain(A.postedPromises(draft, posts, null, memo)), plain(A.postedPromises(draft, posts, null)));
  assert.deepEqual(Object.keys(memo).sort(), posts.map((p) => 't' + p.text).sort());
  const cached = memo['t' + posts[0].text];
  const edited = plain(A.postedPromises(pNew, posts, null, memo));
  assert.equal(memo['t' + posts[0].text], cached);
  assert.deepEqual(edited, plain(A.postedPromises(pNew, posts, null)));
});

test('promiseChecklist matches 3.14 without posts and groups Posted first when any draft has posts', () => {
  const noWill = [
    { name: 'R1', hasPosts: true, rows: [{ kind: 'done', sentence: 'We have revised Section 3.', posted: true }] },
  ];
  assert.deepEqual(plain(A.promiseChecklist(noWill)), []);

  // No group hasPosts: identical to 3.14 (no headings, whitespace collapsed, will only).
  const unpostedGroups = [
    {
      name: 'Reviewer Ab12',
      hasPosts: false,
      rows: [
        { kind: 'will', sentence: 'We will\nadd an ablation.', posted: false },
        { kind: 'done', sentence: 'We have revised Section 2.', posted: false },
      ],
    },
    {
      name: 'Reviewer Ef56',
      hasPosts: false,
      rows: [{ kind: 'will', sentence: 'We will release our code.', posted: false }],
    },
  ];
  assert.deepEqual(plain(A.promiseChecklist(unpostedGroups)), [
    '- [ ] We will add an ablation. (Reviewer Ab12)',
    '- [ ] We will release our code. (Reviewer Ef56)',
  ]);

  // With posts: Posted first (in display and panel order), blank line, Not marked as posted.
  const mixedGroups = [
    {
      name: 'R1',
      hasPosts: true,
      rows: [
        { kind: 'will', sentence: 'We will add Table 4.', posted: true },
        { kind: 'will', sentence: 'We will add a new plot.', posted: false },
        { kind: 'will', sentence: 'We will release the checkpoint.', posted: true },
      ],
    },
    {
      name: 'R2',
      hasPosts: false,
      rows: [{ kind: 'will', sentence: 'We will clarify Section 3.', posted: false }],
    },
  ];
  assert.deepEqual(plain(A.promiseChecklist(mixedGroups)), [
    'Posted',
    '- [ ] We will add Table 4. (R1)',
    '- [ ] We will release the checkpoint. (R1)',
    '',
    'Not marked as posted',
    '- [ ] We will add a new plot. (R1)',
    '- [ ] We will clarify Section 3. (R2)',
  ]);

  // Only posted items -> omit Not marked as posted heading and blank line.
  const onlyPosted = [
    { name: 'R1', hasPosts: true, rows: [{ kind: 'will', sentence: 'We will release our code.', posted: true }] },
  ];
  assert.deepEqual(plain(A.promiseChecklist(onlyPosted)), [
    'Posted',
    '- [ ] We will release our code. (R1)',
  ]);

  // hasPosts true on one draft, but only unposted will items exist -> omit Posted heading.
  const onlyUnposted = [
    { name: 'R1', hasPosts: true, rows: [] },
    { name: 'R2', hasPosts: false, rows: [{ kind: 'will', sentence: 'We will clarify Section 3.', posted: false }] },
  ];
  assert.deepEqual(plain(A.promiseChecklist(onlyUnposted)), [
    'Not marked as posted',
    '- [ ] We will clarify Section 3. (R2)',
  ]);
});

test('draftsFile, readDraftsFile and importPlan round trip posted and drop bad entries', () => {
  const posts = [
    { at: 2000, text: 'Second post.' },
    { at: 1000, text: 'First post.' },
  ];
  const file = A.draftsFile([
    { name: 'R1', text: 'Current text.', paper: 'Paper A', venue: 'icml', posted: posts },
    { name: 'R2', text: 'Unposted text.', posted: [] },
  ], 3000);
  const parsedJson = JSON.parse(file);
  assert.equal(parsedJson.version, 1);
  assert.deepEqual(parsedJson.drafts[0].posted, [
    { at: 1000, text: 'First post.' },
    { at: 2000, text: 'Second post.' },
  ]);
  assert.equal('posted' in parsedJson.drafts[1], false);

  const read = plain(A.readDraftsFile(file, 'backup.json'));
  assert.equal(read.error, null);
  assert.deepEqual(read.drafts[0].posted, [
    { at: 1000, text: 'First post.' },
    { at: 2000, text: 'Second post.' },
  ]);
  assert.equal('posted' in read.drafts[1], false);

  // Bad entries inside posted are dropped; all-bad posted omits the field; CRLF normalized.
  const dirty = JSON.stringify({
    format: 'rebuttal-bench-drafts',
    version: 1,
    drafts: [
      {
        name: 'R1',
        text: 'Line 1\r\nLine 2',
        posted: [{ at: 'bad', text: 'x' }, { at: 500, text: 'Post\r\nline' }, null],
      },
      {
        name: 'R2',
        text: 'Other',
        posted: [{ at: NaN, text: 'nope' }],
      },
      {
        name: 'R3',
        text: 'Third',
        posted: 'garbage',
      },
    ],
  });
  const cleaned = plain(A.readDraftsFile(dirty, 'dirty.json'));
  assert.equal(cleaned.error, null);
  assert.deepEqual(cleaned.drafts[0].posted, [{ at: 500, text: 'Post\nline' }]);
  assert.equal('posted' in cleaned.drafts[1], false);
  assert.equal('posted' in cleaned.drafts[2], false);

  // importPlan preserves posted on added drafts.
  const plan = plain(A.importPlan(
    [{ name: 'R2', text: 'Unposted text.', scope: '' }],
    read.drafts.map((d) => ({ ...d, scope: '' }))
  ));
  assert.equal(plan.same, 1);
  assert.equal(plan.add.length, 1);
  assert.equal(plan.add[0].name, 'R1');
  assert.deepEqual(plan.add[0].posted, [
    { at: 1000, text: 'First post.' },
    { at: 2000, text: 'Second post.' },
  ]);
});

// The users write each round in the same draft: the follow-up no longer
// repeats the rebuttal, which the reviewer has read in an earlier post.
const REVIEW = [
  'Weaknesses:',
  '1. The method lacks ablations on the number of experts.',
  '2. Missing comparison with Switch Transformer.',
  'Questions:',
  '- Why is the load-balancing loss weighted by 0.01?',
].join('\n');
const ROUND1 = '**W1.** We added ablations (Table R1).\n\n**W2.** We compare with Switch Transformer.\n\n**Q1.** It follows prior work.';
const ROUND2 = 'Thank you for the follow-up. The weight was tuned on the validation set.';

test('coverageWithPosts counts a point answered in a recorded post, naming the newest such post', () => {
  const points = A.reviewPoints(REVIEW).points;
  // No posts: exactly reviewCoverage.
  assert.deepEqual(plain(A.coverageWithPosts(points, ROUND2, [])), plain(A.reviewCoverage(points, ROUND2)));
  assert.deepEqual(plain(A.coverageWithPosts(points, ROUND2, null)), plain(A.reviewCoverage(points, ROUND2)));
  // Round 2 in the same draft: the points come from post 1.
  const posts = [{ at: 1, text: ROUND1 + '\n' }];
  assert.deepEqual(plain(A.coverageWithPosts(points, ROUND2, posts)).map((c) => [c.label, c.status, c.post, c.start]),
    [['W1', 'posted', 0, -1], ['W2', 'posted', 0, -1], ['Q1', 'posted', 0, -1]]);
  // What the draft itself answers keeps its own status and offsets.
  const both = ROUND2 + '\n\n**Q1.** Tuned in {0.001, 0.01, 0.1}.';
  const cov = plain(A.coverageWithPosts(points, both, posts));
  assert.deepEqual(cov.map((c) => c.status), ['posted', 'posted', 'labelled']);
  assert.ok(cov[2].start >= 0);
  // A later post that answers a point again is the one named.
  const two = [{ at: 1, text: ROUND1 }, { at: 2, text: '**W2.** Now at 1B as well.' }];
  assert.deepEqual(plain(A.coverageWithPosts(points, ROUND2, two)).map((c) => [c.label, c.post]),
    [['W1', 0], ['W2', 1], ['Q1', 0]]);
  // A post that answers nothing leaves the points open.
  assert.deepEqual(plain(A.coverageWithPosts(points, ROUND2, [{ at: 1, text: 'Thanks.' }])).map((c) => c.status),
    ['missing', 'missing', 'missing']);
});

test('draftReadiness counts the points answered in recorded posts', () => {
  const without = plain(A.draftReadiness(ROUND2, { limit: 5000, review: REVIEW }));
  assert.deepEqual(without.coverage, { covered: 0, total: 3 });
  assert.equal(without.ready, false);
  const withPosts = plain(A.draftReadiness(ROUND2, { limit: 5000, review: REVIEW, posts: [{ at: 1, text: ROUND1 }] }));
  assert.deepEqual(withPosts.coverage, { covered: 3, total: 3 });
  assert.equal(withPosts.ready, true);
});

test('importPlan: a draft with posts is here only when a draft of the same text holds its posts', () => {
  const posts = [{ at: 1, text: 'Round one.' }];
  // A fresh page has a blank draft; the cleared draft of the file has posts.
  const fresh = plain(A.importPlan([{ name: 'Draft 1', text: '', posted: [] }], [{ name: 'R2', text: '', posted: posts }]));
  assert.equal(fresh.same, 0);
  assert.deepEqual(fresh.add.map((d) => [d.name, d.posted.length]), [['R2', 1]]);
  // The same export imported again adds nothing.
  const again = plain(A.importPlan([{ name: 'R2', text: '', posted: posts }], [{ name: 'R2', text: '', posted: posts }]));
  assert.equal(again.same, 1);
  assert.equal(again.add.length, 0);
  // A draft here with more posts than the file's holds them all.
  const more = plain(A.importPlan([{ name: 'R2', text: 'x', posted: posts.concat([{ at: 2, text: 'Two.' }]) }],
    [{ name: 'R2', text: 'x', posted: posts }]));
  assert.equal(more.same, 1);
  // Without posts in the file, by text alone, as in 3.14.
  const old = plain(A.importPlan([{ name: 'R2', text: 'x', posted: posts }], [{ name: 'R2', text: 'x' }]));
  assert.equal(old.same, 1);
  // The same draft twice in one file: the second is already here.
  const twice = plain(A.importPlan([], [{ name: 'R2', text: '', posted: posts }, { name: 'R2', text: '', posted: posts }]));
  assert.equal(twice.add.length, 1);
  assert.equal(twice.same, 1);
});

test('postedChanged reads line breaks as a textarea gives them', () => {
  const posts = [{ at: 1, text: 'Line one.\nLine two.' }];
  assert.equal(A.postedChanged('Line one.\r\nLine two.\r\n', posts), false);
  assert.equal(A.postedChanged('Line one.\rLine two.', posts), false);
  assert.equal(A.postedChanged('Line one.\r\nLine three.', posts), true);
});
