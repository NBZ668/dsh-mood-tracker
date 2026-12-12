'use strict';

/**
 * 用 GitHub Git Data API 一次性推送，不需要 git 命令。
 *   node scripts/push-github.cjs <owner/repo> <本地根目录>
 * 令牌从 <本地根目录>/.ghtoken 或环境变量 GH_TOKEN 读。
 */

const fs = require('node:fs');
const path = require('node:path');

const OWNER_REPO = process.argv[2];
const ROOT = path.resolve(process.argv[3] || '.');

if (!OWNER_REPO) {
  console.error('用法：node push-github.cjs NBZ668/dsh-token-ledger <根目录>');
  process.exit(1);
}

let token = process.env.GH_TOKEN;
if (!token) {
  const tf = path.join(ROOT, '.ghtoken');
  if (fs.existsSync(tf)) token = fs.readFileSync(tf, 'utf8').trim();
}
if (!token) {
  console.error('缺少令牌：环境变量 GH_TOKEN 或 .ghtoken 文件');
  process.exit(1);
}

const API = 'https://api.github.com';
const BRANCH = 'main';
function pkgVersion() {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, 'plugin', 'package.json'), 'utf8')).version;
  } catch {
    return 'unknown';
  }
}

const MESSAGE = 'release: 心情系统 v' + pkgVersion() + '\n\n'
  + '三维坐标（X 社交 / Y 能量 / Z 自信）各 ±100，坐标内二十一档：\n'
  + '含开心（三轴一起往上）、放心（刚被哄过）、骄傲上天（三轴全满）。\n'
  + '事件表 24 条三类：自动 6、语境 17、附加情绪 1；同类事件 30 分钟内连发会加码。\n'
  + '附加情绪（害羞）不占坐标，单独挂 10 分钟自己散。\n'
  + '0.2.5：不再往会话里注入心情，改成写 data/mood-line.json（brief / full / t），\n'
  + '由 QQ 插件在同一轮消息末尾拼出来。心情没变不重写，半小时至少刷一次。\n'
  + '每天首次写盘前自动备份到 data/backups（留 7 份）；CLI 有 backup / export / reset。';

const FILES = [
  'LICENSE',
  'README.md',
  'EVENTS.md',
  'mood-cli.cjs',
  'test.cjs',
  'lib/mood.js',
  'plugin/client.js',
  'plugin/cordis.patch.yml',
  'plugin/icon.svg',
  'plugin/index.js',
  'plugin/package.json',
  'plugin/README.md',
  'plugin/lib/mood.js',
  'plugin/lib/package.json',
  'scripts/push-github.cjs',
];

async function api(method, endpoint, body) {
  const res = await fetch(API + endpoint, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'content-type': 'application/json',
      'user-agent': 'dsh-token-ledger-publisher',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch (e) { /* 非 JSON */ }
  if (!res.ok) {
    throw new Error(`${method} ${endpoint} -> ${res.status} ${text.slice(0, 300)}`);
  }
  return json;
}

(async () => {
  console.log(`目标仓库：${OWNER_REPO}`);
  console.log(`本地根目录：${ROOT}\n`);

  // 0. 空仓库没法直接用 Git Data API，先塞一个文件把仓库「点着」
  try {
    await api('GET', `/repos/${OWNER_REPO}/contents/README.md`);
  } catch (err) {
    if (/404/.test(err.message)) {
      console.log('仓库还是空的，先建一个 README 把底提交打出来');
      const seed = '# dsh-token-ledger\n';
      await api('PUT', `/repos/${OWNER_REPO}/contents/README.md`, {
        message: 'chore: init',
        content: Buffer.from(seed).toString('base64'),
      });
      console.log('底提交已建立\n');
    } else {
      throw err;
    }
  }

  // 1. 每个文件建 blob
  const tree = [];
  for (const rel of FILES) {
    const abs = path.join(ROOT, rel);
    if (!fs.existsSync(abs)) {
      console.warn(`  跳过（不存在）：${rel}`);
      continue;
    }
    const buf = fs.readFileSync(abs);
    const blob = await api('POST', `/repos/${OWNER_REPO}/git/blobs`, {
      content: buf.toString('base64'),
      encoding: 'base64',
    });
    tree.push({ path: rel, mode: '100644', type: 'blob', sha: blob.sha });
    console.log(`  blob ${rel} (${buf.length} B)`);
  }

  // 2. 建 tree
  const treeRes = await api('POST', `/repos/${OWNER_REPO}/git/trees`, { tree });
  console.log(`\ntree ${treeRes.sha}`);

  // 3. 建 commit（把底提交当 parent）
  let parents = [];
  try {
    const info = await api('GET', `/repos/${OWNER_REPO}/branches/${BRANCH}`);
    if (info && info.commit && info.commit.sha) parents = [info.commit.sha];
  } catch (e) { /* 没有分支就留空 */ }
  const commit = await api('POST', `/repos/${OWNER_REPO}/git/commits`, {
    message: MESSAGE,
    tree: treeRes.sha,
    parents,
  });
  console.log(`commit ${commit.sha}`);

  // 4. 建/更新分支引用
  try {
    await api('POST', `/repos/${OWNER_REPO}/git/refs`, {
      ref: `refs/heads/${BRANCH}`,
      sha: commit.sha,
    });
    console.log(`分支 ${BRANCH} 已创建`);
  } catch (err) {
    if (!/422|already exists/.test(err.message)) throw err;
    await api('PATCH', `/repos/${OWNER_REPO}/git/refs/heads/${BRANCH}`, {
      sha: commit.sha,
      force: true,
    });
    console.log(`分支 ${BRANCH} 已更新`);
  }

  console.log(`\n完成：https://github.com/${OWNER_REPO}`);
})().catch((err) => {
  console.error('\n失败：', err.message);
  process.exit(1);
});