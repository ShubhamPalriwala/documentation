#!/usr/bin/env node
// Nightly digest of community forum conversations. Lists topics on
// community.temporal.io that had activity in the lookback window, and posts the
// list to an internal Slack channel through an incoming webhook.
//
// The forum is read through the public Discourse JSON API (/latest.json), which
// needs no auth.
//
// Environment:
//   LOOKBACK_HOURS         Window to report on. Default 24.
//   DIGEST_SLACK_WEBHOOK   Incoming webhook for the internal channel. When
//                          unset, or with --dry-run, the report is printed
//                          instead of posted.
//   GITHUB_STEP_SUMMARY    Set by GitHub Actions; the report is also written
//                          there.
//
// Usage: node bin/community-digest.js [--dry-run]

const fs = require('node:fs');

const FORUM_ORIGIN = 'https://community.temporal.io';
const USER_AGENT = 'temporal-docs-community-digest';
const HOUR_MS = 60 * 60 * 1000;
// Forum pages to read at most. Each page holds 30 topics, sorted by activity.
const MAX_FORUM_PAGES = 10;
// Slack rejects a section block over 3000 characters and a message over 50
// blocks.
const MAX_SECTION_CHARS = 2900;
const MAX_BLOCKS = 50;

async function getJson(url) {
  const res = await fetch(url, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`${url} returned ${res.status}`);
  return res.json();
}

function forumTopicsInWindow(topics, sinceMs) {
  // Pinned topics sort first regardless of activity, so filter every topic by
  // its own timestamp instead of stopping at the first old one.
  return topics
    .filter((t) => Date.parse(t.last_posted_at || t.created_at) >= sinceMs)
    .map((t) => ({
      title: t.title,
      url: `${FORUM_ORIGIN}/t/${t.slug}/${t.id}`,
      isNew: Date.parse(t.created_at) >= sinceMs,
      replies: Math.max(0, (t.posts_count || 1) - 1),
    }));
}

async function fetchForum(sinceMs) {
  const found = [];
  for (let page = 0; page < MAX_FORUM_PAGES; page++) {
    const data = await getJson(`${FORUM_ORIGIN}/latest.json?order=activity&page=${page}`);
    const topics = data.topic_list?.topics || [];
    found.push(...forumTopicsInWindow(topics, sinceMs));
    const unpinned = topics.filter((t) => !t.pinned);
    const oldest = unpinned[unpinned.length - 1];
    const reachedEnd = !data.topic_list?.more_topics_url || topics.length === 0;
    if (reachedEnd || (oldest && Date.parse(oldest.last_posted_at) < sinceMs)) break;
  }
  return found;
}

const escapeMrkdwn = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function line(item) {
  const status = item.replies === 0 ? '*no replies*' : `${item.replies} ${item.replies === 1 ? 'reply' : 'replies'}`;
  return `• <${item.url}|${escapeMrkdwn(item.title)}> (${item.isNew ? 'new' : 'updated'}, ${status})`;
}

// Unanswered first, then new, so the topics that need someone come first.
function sortItems(items) {
  return [...items].sort((a, b) => (b.replies === 0) - (a.replies === 0) || b.isNew - a.isNew);
}

function buildReport({ hours, topics }) {
  const open = topics.filter((t) => t.replies === 0).length;
  return {
    title: `Community forum digest: the last ${hours} hours`,
    heading: `*<${FORUM_ORIGIN}|community.temporal.io>*: ${topics.length} active, ${open} with no replies`,
    lines: sortItems(topics).map(line),
  };
}

function toSlackBlocks({ title, heading, lines }) {
  const blocks = [{ type: 'header', text: { type: 'plain_text', text: title } }];
  let chunk = lines.length ? heading : `${heading}\nNothing in this window.`;
  for (const l of lines) {
    if (chunk.length + l.length + 1 > MAX_SECTION_CHARS) {
      blocks.push({ type: 'section', text: { type: 'mrkdwn', text: chunk } });
      chunk = '';
    }
    chunk += `${chunk ? '\n' : ''}${l}`;
  }
  blocks.push({ type: 'section', text: { type: 'mrkdwn', text: chunk } });
  if (blocks.length > MAX_BLOCKS) {
    blocks.length = MAX_BLOCKS - 1;
    blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text: 'Truncated: too many topics for one message.' }] });
  }
  return blocks;
}

function toMarkdown({ title, heading, lines }) {
  const md = (s) =>
    s.replace(/<([^|>]+)\|([^>]+)>/g, '[$2]($1)').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  return [`## ${title}`, '', md(heading.replace(/\*/g, '**')), '', ...lines.map((l) => md(l.replace(/^• /, '- ')))].join('\n');
}

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const hours = Number(process.env.LOOKBACK_HOURS || 24);
  if (!Number.isFinite(hours) || hours <= 0) {
    throw new Error(`LOOKBACK_HOURS must be a positive number, got ${process.env.LOOKBACK_HOURS}`);
  }
  const topics = await fetchForum(Date.now() - hours * HOUR_MS);

  const report = buildReport({ hours, topics });
  const markdown = toMarkdown(report);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`);

  const webhook = process.env.DIGEST_SLACK_WEBHOOK;
  if (dryRun || !webhook) {
    console.log(markdown);
    if (!webhook && !dryRun) console.log('\nDIGEST_SLACK_WEBHOOK is not set, so nothing was posted.');
    return;
  }
  const res = await fetch(webhook, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: report.title, blocks: toSlackBlocks(report) }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`Slack webhook returned ${res.status}: ${await res.text()}`);
  console.log(`Posted ${topics.length} forum topics.`);
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}

module.exports = { forumTopicsInWindow, sortItems, buildReport, toSlackBlocks, toMarkdown };
