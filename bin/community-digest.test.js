const test = require('node:test');
const assert = require('node:assert');
const { forumTopicsInWindow, sortItems, buildReport, toSlackBlocks, toMarkdown } = require('./community-digest');

const SINCE = Date.parse('2026-12-13T00:00:00Z');

test('keeps topics active in the window, including pinned ones out of order', () => {
  const topics = [
    { id: 1, slug: 'welcome', title: 'Welcome', pinned: true, created_at: '2022-01-01T00:00:00Z', last_posted_at: '2026-11-01T00:00:00Z', posts_count: 7 },
    { id: 2, slug: 'new-q', title: 'New question', created_at: '2026-12-13T05:00:00Z', last_posted_at: '2026-12-13T05:00:00Z', posts_count: 1 },
    { id: 3, slug: 'old-q', title: 'Old question', created_at: '2026-10-01T00:00:00Z', last_posted_at: '2026-12-13T06:00:00Z', posts_count: 4 },
    { id: 4, slug: 'stale', title: 'Stale', created_at: '2026-10-01T00:00:00Z', last_posted_at: '2026-12-01T00:00:00Z', posts_count: 2 },
  ];
  assert.deepStrictEqual(forumTopicsInWindow(topics, SINCE), [
    { title: 'New question', url: 'https://community.temporal.io/t/new-q/2', isNew: true, replies: 0 },
    { title: 'Old question', url: 'https://community.temporal.io/t/old-q/3', isNew: false, replies: 3 },
  ]);
});

test('sortItems puts unanswered first, then new', () => {
  const items = [
    { title: 'a', replies: 2, isNew: false },
    { title: 'b', replies: 0, isNew: false },
    { title: 'c', replies: 1, isNew: true },
    { title: 'd', replies: 0, isNew: true },
  ];
  assert.deepStrictEqual(sortItems(items).map((i) => i.title), ['d', 'b', 'c', 'a']);
});

test('report escapes titles, splits long sections, and renders Markdown', () => {
  const topics = Array.from({ length: 80 }, (_, i) => ({ title: `Q <${i}> & more ${'x'.repeat(40)}`, url: `https://f/${i}`, isNew: true, replies: 0 }));
  const report = buildReport({ hours: 24, topics });
  const blocks = toSlackBlocks(report);
  assert.ok(blocks.length > 3);
  assert.ok(blocks.every((b) => !b.text || b.text.text.length <= 3000));
  assert.match(blocks[1].text.text, /Q &lt;0&gt; &amp; more/);
  assert.match(toMarkdown(report), /- \[Q <0> & more x+\]\(https:\/\/f\/0\)/);
});

test('an empty window says so', () => {
  const blocks = toSlackBlocks(buildReport({ hours: 24, topics: [] }));
  assert.match(blocks[1].text.text, /0 active, 0 with no replies\nNothing in this window\./);
});
