import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const skillsRoot = path.join(rootDir, 'skills');
const SKILL_NAMES = ['datavoice-processing', 'datavoice-analysis', 'datavoice-insight'];

function parseFrontmatter(md) {
  assert.ok(md.startsWith('---\n') || md.startsWith('---\r\n'), 'SKILL.md 必须以 YAML frontmatter 开头');
  const lines = md.split(/\r?\n/);
  const end = lines.findIndex((l, i) => i > 0 && l.trim() === '---');
  assert.ok(end > 1, 'frontmatter 未闭合');
  const fmLines = lines.slice(1, end);
  const bodyLines = lines.slice(end + 1);
  const data = {};
  let inMetadata = false;
  for (const raw of fmLines) {
    if (!raw.trim() || raw.trim().startsWith('#')) continue;
    if (raw.startsWith('  ') && inMetadata) {
      const idx = raw.indexOf(':');
      if (idx > 0) {
        data.metadata = data.metadata || {};
        data.metadata[raw.slice(0, idx).trim()] = raw.slice(idx + 1).trim().replace(/^['"]|['"]$/g, '');
      }
      continue;
    }
    inMetadata = false;
    const m = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(raw);
    assert.ok(m, '不支持的 frontmatter 行: ' + raw);
    const key = m[1];
    const val = m[2].trim();
    if (key === 'metadata') {
      data.metadata = {};
      inMetadata = true;
      if (val) data.metadata = JSON.parse(val);
    } else {
      data[key] = val.replace(/^['"]|['"]$/g, '');
    }
  }
  return { data, body: bodyLines.join('\n') };
}

test('Skill 标准规范：3 个职能 Skill 目录结构与 frontmatter 严格符合 Agent Skills 规范', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
  for (const f of pkg.files) assert.ok(f === 'skills' || typeof f === 'string', 'package.json files 合法');
  assert.ok(pkg.files.includes('skills'), 'package.json files 必须包含 skills');
  assert.ok(pkg.files.includes('scripts/skill-sync-core.mjs'), '必须随包发布 skill-sync-core.mjs');
  assert.ok(pkg.files.includes('scripts/datavoice-skills.mjs'), '必须随包发布独立 CLI 脚本');

  const topDirs = fs.readdirSync(skillsRoot, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
  assert.deepEqual(topDirs, SKILL_NAMES.slice().sort(), 'skills/ 下应恰好只有 3 个目标 Skill 目录');

  for (const name of SKILL_NAMES) {
    const dir = path.join(skillsRoot, name);
    assert.match(name, /^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'skill 名必须 kebab-case');
    const md = fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8');
    const { data, body } = parseFrontmatter(md);
    assert.equal(data.name, name, name + ' 的 frontmatter name 必须与目录名一致');
    assert.ok(typeof data.description === 'string' && data.description.length >= 40 && data.description.length <= 1024, name + ' description 长度需在 40~1024 字符之间');
    assert.ok(/(当|Use when)/.test(data.description), name + ' description 必须包含触发场景说明');
    assert.equal(data.license, 'MIT', name + ' 必须声明 MIT license');
    assert.ok(data.metadata && data.metadata.version === pkg.version, name + ' metadata.version 必须与插件版本同步 (' + pkg.version + ')');
    assert.ok(body.split('\n').length <= 200, name + ' SKILL.md 正文应控制在 200 行以内（当前 ' + body.split('\n').length + ' 行）');
    assert.ok(md.includes('references/data-profile-integration.md'), name + ' 必须链接到档案联动说明');
    assert.ok(md.includes('references/'), name + ' 必须包含按需读取 references 的导航');
  }
});

test('Skill 渐进式披露规范：references 一层引用、无死链、长文档带目录，脚本零外部依赖且可执行', () => {
  for (const name of SKILL_NAMES) {
    const dir = path.join(skillsRoot, name);
    const refDir = path.join(dir, 'references');
    const scriptDir = path.join(dir, 'scripts');
    assert.ok(fs.existsSync(refDir) && fs.statSync(refDir).isDirectory(), name + ' 必须有 references/');
    assert.ok(fs.existsSync(scriptDir) && fs.statSync(scriptDir).isDirectory(), name + ' 必须有 scripts/');

    // 1) 一层引用：SKILL.md 直接链接所有业务 reference（不含联动条件增强文件除外，也要求链接）；references 内部绝不再链接其它 .md（防 A→B→C 套娃）
    const skillText = fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8');
    const refFiles = fs.readdirSync(refDir).filter((f) => f.endsWith('.md')).sort();
    assert.ok(refFiles.length >= 5, name + ' 至少包含 4 个方法论 reference + 1 个档案联动 reference');
    for (const rf of refFiles) {
      assert.ok(skillText.includes('references/' + rf), name + ' SKILL.md 未直接链接 references/' + rf + '（必须一层直达）');
      const rtxt = fs.readFileSync(path.join(refDir, rf), 'utf8');
      const mdLinks = Array.from(rtxt.matchAll(/\]\(([^)]+\.md(?:#[^)]*)?)\)/g)).map((m) => m[1]);
      assert.deepEqual(mdLinks, [], name + '/references/' + rf + ' 存在二次套娃链接: ' + mdLinks.join(', '));
      if (rtxt.split('\n').length > 100) {
        const headLines = rtxt.split('\n').slice(0, 15).join('\n');
        assert.ok(/##\s*(目录|Contents)/.test(headLines), name + '/references/' + rf + ' 超过 100 行但顶部缺少目录');
      }
    }

    // 2) 脚本检查：纯 node: 或相对导入、chmod +x、--help 退出 0、正常 JSON 输出、参数错误非零退出
    const scripts = fs.readdirSync(scriptDir).filter((f) => f.endsWith('.mjs')).sort();
    assert.ok(scripts.length >= 1, name + ' 至少提供一个 .mjs 脚本');
    for (const sf of scripts) {
      const sp = path.join(scriptDir, sf);
      const st = fs.statSync(sp);
      assert.ok((st.mode & 0o111) !== 0, name + '/scripts/' + sf + ' 必须具有可执行权限（chmod +x）');
      const code = fs.readFileSync(sp, 'utf8');
      const importMatches = Array.from(code.matchAll(/\b(?:import|from)\s+['"]([^'"]+)['"]/g)).map((m) => m[1]);
      for (const imp of importMatches) {
        assert.ok(imp.startsWith('node:') || imp.startsWith('.') || imp.startsWith('/'), '禁止外部 npm 依赖导入: ' + imp + '（在 ' + sf + '）');
      }
      const chk = spawnSync(process.execPath, ['--check', sp], { encoding: 'utf8' });
      assert.equal(chk.status, 0, sf + ' 语法错误: ' + chk.stderr);

      const help = spawnSync(process.execPath, [sp, '--help'], { encoding: 'utf8' });
      assert.equal(help.status, 0, sf + ' --help 应以退出码 0 结束');
      assert.ok(help.stdout.length > 60, sf + ' --help 输出过短，缺少使用说明');

      const bad = spawnSync(process.execPath, [sp, '--definitely-unknown-flag'], { encoding: 'utf8' });
      assert.notEqual(bad.status, 0, sf + ' 对未知参数必须返回非零退出码');
      assert.ok((bad.stderr || '').length > 0, sf + ' 参数错误应在 stderr 输出提示');
    }
  }
});
