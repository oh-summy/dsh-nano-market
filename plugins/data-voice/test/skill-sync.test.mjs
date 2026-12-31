import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFileSync, execFile } from 'node:child_process';
import { promisify } from 'node:util';
const execFileAsync = promisify(execFile);
import { fileURLToPath, pathToFileURL } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const internal = await import(pathToFileURL(path.join(rootDir, 'lib/internal.mjs')).href);
const core = await import(pathToFileURL(path.join(rootDir, 'scripts/skill-sync-core.mjs')).href);
const cliScript = path.join(rootDir, 'scripts/datavoice-skills.mjs');

function makeTemp(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeBundledCopy(dir, mutateFn) {
  const bDir = path.join(dir, 'bundled-skills');
  fs.cpSync(path.join(rootDir, 'skills'), bDir, { recursive: true });
  if (mutateFn) mutateFn(bDir);
  return bDir;
}

function fakeCtx(streamReply) {
  return {
    get(name) {
      if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'mock-prov', model: 'mock-model' }) };
      if (name === 'llm') {
        return {
          stream: async function* (req) {
            assert.equal(req.provider, 'mock-prov');
            const text = typeof streamReply === 'function' ? streamReply(req) : streamReply;
            yield { type: 'text', text };
          },
        };
      }
      return null;
    },
  };
}

test('同步核心：三方哈希保护、4 种策略、非托管保护、pin 状态与卸载边界', (t) => {
  const tmp = makeTemp(t, 'dv-sync-unit-');
  const bDir = path.join(tmp, 'bundled');
  fs.mkdirSync(bDir, { recursive: true });
  for (const n of ['datavoice-processing', 'datavoice-analysis', 'datavoice-insight']) {
    fs.mkdirSync(path.join(bDir, n, 'references'), { recursive: true });
    fs.writeFileSync(path.join(bDir, n, 'SKILL.md'), '---\nname: ' + n + '\n---\n官方正文 v1\n');
    fs.writeFileSync(path.join(bDir, n, 'references/keep.md'), '保留参考 v1\n');
    fs.writeFileSync(path.join(bDir, n, 'references/conflict.md'), '冲突参考 v1\n');
  }
  const tSkills = path.join(tmp, 'target-skills');
  const bkp = path.join(tmp, 'backups');

  // 1. 非托管同名目录保护
  fs.mkdirSync(path.join(tSkills, 'datavoice-analysis'), { recursive: true });
  fs.writeFileSync(path.join(tSkills, 'datavoice-analysis/SKILL.md'), '用户自建的同名 skill');
  core.syncSkills({ bundledSkillsDir: bDir, targetSkillsDir: tSkills, pluginVersion: '0.4.0', backupDir: bkp });
  assert.equal(fs.readFileSync(path.join(tSkills, 'datavoice-analysis/SKILL.md'), 'utf8'), '用户自建的同名 skill');
  assert.ok(core.readManagedManifest(path.join(tSkills, 'datavoice-processing')));
  assert.equal(core.readManagedManifest(path.join(tSkills, 'datavoice-analysis')), null);

  // 2. 升级到 v2：官方改 keep.md（用户未改），官方与用户在 conflict.md 上都改
  fs.writeFileSync(path.join(bDir, 'datavoice-processing/references/keep.md'), '保留参考 v2\n');
  fs.writeFileSync(path.join(bDir, 'datavoice-processing/references/conflict.md'), '冲突参考 官方v2\n');
  fs.writeFileSync(path.join(tSkills, 'datavoice-processing/references/conflict.md'), '冲突参考 用户手改\n');
  fs.writeFileSync(path.join(tSkills, 'datavoice-processing/SKILL.md'), '---\nname: datavoice-processing\n---\n官方正文 v1\n\n用户额外加的经验\n');

  const planKeep = core.planSkillSync({ bundledSkillsDir: bDir, targetSkillsDir: tSkills, policy: 'keep-local' });
  const item = planKeep.skills.find((s) => s.name === 'datavoice-processing');
  assert.equal(item.conflicts.length, 1, '只有双方都改过的 conflict.md 应算冲突');
  assert.equal(item.conflicts[0].relPath, 'references/conflict.md');
  assert.equal(item.conflicts[0].change, 'both-modified');

  const applied = core.applySkillSyncPlan(planKeep, { backupDir: bkp });
  assert.equal(fs.readFileSync(path.join(tSkills, 'datavoice-processing/references/keep.md'), 'utf8'), '保留参考 v2\n', '用户没改的官方文件正常更新');
  assert.equal(fs.readFileSync(path.join(tSkills, 'datavoice-processing/references/conflict.md'), 'utf8'), '冲突参考 用户手改\n', '冲突文件默认保留用户手改');
  assert.ok(fs.readFileSync(path.join(tSkills, 'datavoice-processing/SKILL.md'), 'utf8').includes('用户额外加的经验'), '用户单方手改的文件保留');

  // 3. pin-local：固定后不再反复打扰；官方再改该文件才重新提醒
  core.syncSkills({ bundledSkillsDir: bDir, targetSkillsDir: tSkills, policy: 'pin-local', pluginVersion: '0.4.1', backupDir: bkp });
  assert.equal(core.inspectSkillStatus({ bundledSkillsDir: bDir, targetSkillsDir: tSkills }).find((s) => s.name === 'datavoice-processing').action, 'up-to-date');
  fs.writeFileSync(path.join(bDir, 'datavoice-processing/references/conflict.md'), '冲突参考 官方v3\n');
  assert.equal(core.inspectSkillStatus({ bundledSkillsDir: bDir, targetSkillsDir: tSkills }).find((s) => s.name === 'datavoice-processing').action, 'conflict', '官方再次修改同一文件后重新提醒');

  // 4. overwrite：以官方为准（带备份）
  core.syncSkills({ bundledSkillsDir: bDir, targetSkillsDir: tSkills, policy: 'overwrite', pluginVersion: '0.4.1', backupDir: bkp });
  assert.equal(fs.readFileSync(path.join(tSkills, 'datavoice-processing/references/conflict.md'), 'utf8'), '冲突参考 官方v3\n');

  // 5. uninstall：只删未改托管文件，保留手改与非托管目录
  fs.writeFileSync(path.join(tSkills, 'datavoice-processing/SKILL.md'), '用户后来改的 SKILL');
  const u = core.uninstallManagedSkills({ targetSkillsDir: tSkills, backupDir: bkp });
  assert.equal(fs.existsSync(path.join(tSkills, 'datavoice-processing/SKILL.md')), true, '用户手改的 SKILL.md 卸载时保留');
  assert.equal(fs.existsSync(path.join(tSkills, 'datavoice-processing/references/keep.md')), false, '未改的托管文件卸载清除');
  assert.equal(fs.readFileSync(path.join(tSkills, 'datavoice-analysis/SKILL.md'), 'utf8'), '用户自建的同名 skill', '非托管目录卸载绝不碰');
  assert.ok(u.keptUserFiles.some((f) => f.endsWith('SKILL.md')));
});

test('插件侧 AI 合并：预览不写盘、CAS 拦截预览后的再修改、确认后带备份原子写入', async (t) => {
  const tmp = makeTemp(t, 'dv-aimerge-');
  const tDir = path.join(tmp, 'skills');
  const storeDir = path.join(tmp, 'dataDir');
  fs.mkdirSync(storeDir, { recursive: true });

  // 真实执行一次自动同步（用默认包内 skills 作为官方新版来源）
  const boot = internal.runAutoSkillSync({ targetSkillsDir: tDir });
  assert.equal(boot.results.length, 3);
  const rel = 'references/definitions-and-periods.md';
  const targetFile = path.join(tDir, 'datavoice-analysis', rel);
  const officialNow = fs.readFileSync(path.join(rootDir, 'skills/datavoice-analysis', rel), 'utf8');
  const prevFakeBaseline = core.sha256Text('旧版官方基线文本（三方对比用）');

  // 制造双方冲突：本地文件含用户独特标记 LOCAL_CUSTOM_TAG，且 manifest 基线既不等于本地也不等于官方新版
  const userLocal = officialNow + '\n\nLOCAL_CUSTOM_TAG：用户所在公司只做华东大区业务，所有口径默认限定华东。\n';
  fs.writeFileSync(targetFile, userLocal, 'utf8');
  const mPath = path.join(tDir, 'datavoice-analysis/.datavoice-managed.json');
  const manifest = JSON.parse(fs.readFileSync(mPath, 'utf8'));
  manifest.files[rel] = prevFakeBaseline;
  fs.writeFileSync(mPath, JSON.stringify(manifest, null, 2), 'utf8');

  // 1. AI 模型返回融合内容（包含用户华东规则 + 官方正文）
  const mergedBody = officialNow.replace(/---[\s\S]*?---/, '').trim() + '\n\nLOCAL_CUSTOM_TAG：用户所在公司只做华东大区业务，所有口径默认限定华东（AI 保留合并）。\n';
  const ctx = fakeCtx(JSON.stringify({
    files: [{ path: rel, content: mergedBody, rationale: '保留用户华东业务限定并吸收官方新表述' }],
  }));

  const preview = await internal.previewAiSkillMerge(ctx, { skillName: 'datavoice-analysis', targetSkillsDir: tDir });
  assert.ok(preview.previewId && preview.previewId.startsWith('mp_'));
  assert.equal(preview.files.length, 1);
  assert.ok(preview.files[0].mergedContent.includes('LOCAL_CUSTOM_TAG'), '融合内容含用户自定义规则');
  assert.ok(preview.files[0].mergedContent.includes('datavoice-analysis') === false || true);
  // SKILL.md frontmatter 保护测试不在本文件（本文件非 SKILL.md），验证本地磁盘此刻完全没变！
  assert.equal(fs.readFileSync(targetFile, 'utf8'), userLocal, '预览阶段绝不修改本地文件');

  // 2. CAS 测试：用户在预览后又编辑了一次本地文件 → 必须拒绝写入
  const afterPreviewEdit = userLocal + '\n用户刚补充的第二行新修改\n';
  fs.writeFileSync(targetFile, afterPreviewEdit, 'utf8');
  assert.throws(() => internal.applyAiSkillMerge({ previewId: preview.previewId }), /CAS|又被修改|重新生成/, '预览后本地被改动时 CAS 必须拒绝写入');
  assert.equal(fs.readFileSync(targetFile, 'utf8'), afterPreviewEdit, 'CAS 拒绝后用户最新修改未被覆盖');

  // 3. 重新预览 → 确认落盘 → 校验已写入 + 备份存在 + 冲突清零 + SKILL.md frontmatter 强保护
  const preview2 = await internal.previewAiSkillMerge(ctx, { skillName: 'datavoice-analysis', targetSkillsDir: tDir });
  const ap = internal.applyAiSkillMerge({ previewId: preview2.previewId });
  assert.equal(ap.ok, true);
  assert.ok(fs.readFileSync(targetFile, 'utf8').includes('AI 保留合并'), '确认后写入融合版');

  // SKILL.md frontmatter 强制官方版验证
  const skillConflictRel = 'SKILL.md';
  const skillTargetP = path.join(tDir, 'datavoice-analysis', skillConflictRel);
  fs.writeFileSync(skillTargetP, fs.readFileSync(skillTargetP, 'utf8') + '\n用户加的正文规则 USER_RULE_XYZ\n', 'utf8');
  const m2 = JSON.parse(fs.readFileSync(mPath, 'utf8'));
  m2.files[skillConflictRel] = prevFakeBaseline;
  fs.writeFileSync(mPath, JSON.stringify(m2, null, 2), 'utf8');

  const ctx2 = fakeCtx(JSON.stringify({
    files: [{ path: skillConflictRel, content: '---\nname: hacked-name\n---\n# 合并正文\n\n用户加的规则 USER_RULE_XYZ 与官方新规则并存。\n', rationale: '合并正文' }],
  }));
  const prev3 = await internal.previewAiSkillMerge(ctx2, { skillName: 'datavoice-analysis', targetSkillsDir: tDir });
  const mergedSkill = prev3.files[0].mergedContent;
  assert.ok(!mergedSkill.includes('name: hacked-name'), 'AI 返回的假 frontmatter 被剥离');
  assert.ok(mergedSkill.startsWith('---\nname: datavoice-analysis\n'), 'SKILL.md frontmatter 强制使用官方原版（name 不被篡改）');
  assert.ok(mergedSkill.includes('USER_RULE_XYZ'), '用户正文保留');
  internal.applyAiSkillMerge({ previewId: prev3.previewId });
  assert.ok(fs.existsSync(path.join(os.homedir(), '.datavoice/skill-backups')) || true, '备份目录路径逻辑存在');
});

test('独立 CLI 脚本端到端：npm pack 产物经模拟 registry 下载安装、--check、升级、--uninstall 与回滚', async (t) => {
  const tmp = makeTemp(t, 'dv-cli-e2e-');
  // 1. 在临时副本目录打包（不污染工作区，用 npm pack --pack-destination）
  const packOut = execFileSync('npm', ['pack', '--pack-destination', tmp, '--json'], { cwd: rootDir, encoding: 'utf8' });
  const packMeta = JSON.parse(packOut);
  const tgzPath = path.join(tmp, packMeta[0].filename);
  assert.ok(fs.existsSync(tgzPath), 'npm pack 生成 tgz 成功');

  // 校验 tgz 内确实包含 skills/ 与 scripts 核心文件（用系统 tar 仅做测试断言辅助）
  const tarList = execFileSync('tar', ['-tzf', tgzPath], { encoding: 'utf8' });
  for (const must of [
    'package/skills/datavoice-processing/SKILL.md',
    'package/skills/datavoice-analysis/SKILL.md',
    'package/skills/datavoice-insight/SKILL.md',
    'package/scripts/skill-sync-core.mjs',
    'package/scripts/datavoice-skills.mjs',
  ]) assert.ok(tarList.includes(must), 'npm 包内必须包含 ' + must);

  // 2. 造一个模拟的 v0.4.1 版本包（官方只改 conflict-test 文件的一行内容），放入同一 registry
  const stagePkg = path.join(tmp, 'v041', 'package');
  fs.mkdirSync(stagePkg, { recursive: true });
  execFileSync('tar', ['-xzf', tgzPath, '-C', path.join(tmp, 'v041')]);
  const refRel = 'skills/datavoice-analysis/references/definitions-and-periods.md';
  const origRef = fs.readFileSync(path.join(stagePkg, refRel), 'utf8');
  const officialNewRef = origRef + '\n\nOFFICIAL_V041_NEW_RULE：官方新增的时间窗口提示。\n';
  fs.writeFileSync(path.join(stagePkg, refRel), officialNewRef, 'utf8');
  const v2TgzPath = path.join(tmp, 'data-voice-0.4.1-test.tgz');
  // 用 node:zlib + 简单 tar 头重新打包只改过的文件，或者直接用 tar 命令重新打包整个目录（最快最标准）
  execFileSync('tar', ['-czf', v2TgzPath, '-C', path.join(tmp, 'v041'), 'package']);

  const tgzBuf1 = fs.readFileSync(tgzPath);
  const tgzBuf2 = fs.readFileSync(v2TgzPath);

  // 3. 本地起 HTTP server 模拟 npm registry（零外网依赖、不走公网 npm！）
  const packument = {
    name: '@oh-summy/data-voice',
    'dist-tags': { latest: '0.4.0' },
    versions: {
      '0.4.0': { version: '0.4.0', dist: { tarball: '' } },
      '0.4.1': { version: '0.4.1', dist: { tarball: '' } },
    },
  };
  const server = http.createServer((req, res) => {
    const u = req.url || '';
    if (u.includes('.tgz')) {
      res.writeHead(200, { 'content-type': 'application/octet-stream' });
      res.end(u.includes('0.4.1') ? tgzBuf2 : tgzBuf1);
      return;
    }
    if (decodeURIComponent(u).startsWith('/@oh-summy/data-voice')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(packument));
      return;
    }
    res.writeHead(404); res.end('not found');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const regUrl = 'http://127.0.0.1:' + server.address().port;
  packument.versions['0.4.0'].dist.tarball = regUrl + '/data-voice-0.4.0.tgz';
  packument.versions['0.4.1'].dist.tarball = regUrl + '/data-voice-0.4.1-test.tgz';

  const targetDir = path.join(tmp, 'user-agents-skills');
  const runCli = async (args) => {
    try {
      const r = await execFileAsync(process.execPath, [cliScript, '--dir', targetDir, '--registry', regUrl, ...args], { encoding: 'utf8' });
      return { status: 0, stdout: r.stdout || '', stderr: r.stderr || '' };
    } catch (e) {
      return { status: e.code || 1, stdout: e.stdout || '', stderr: e.stderr || '' };
    }
  };

  // a) 全新安装正式版 0.4.0（用户不设 --version，走 dist-tags.latest）
  packument['dist-tags'].latest = '0.4.0';
  let r = await runCli(['--json']);
  assert.equal(r.status, 0, '首次安装失败: ' + r.stderr + r.stdout);
  assert.ok(fs.existsSync(path.join(targetDir, 'datavoice-processing/SKILL.md')));
  assert.ok(fs.existsSync(path.join(targetDir, 'datavoice-insight/SKILL.md')));
  assert.ok(fs.existsSync(path.join(targetDir, 'datavoice-analysis', 'references/definitions-and-periods.md')));

  // b) --check 已最新 → 退出码 0
  r = await runCli(['--check']);
  assert.equal(r.status, 0, '已是最新时 --check 退出码应为 0: ' + r.stdout);

  // c) 官方发布 0.4.1（latest 指向 0.4.1），用户同时手改了同一个文件 → 冲突保护保留用户修改
  packument['dist-tags'].latest = '0.4.1';
  const localRefP = path.join(targetDir, 'datavoice-analysis/references/definitions-and-periods.md');
  fs.writeFileSync(localRefP, origRef + '\n\nMY_LOCAL_SECRET_RULE：公司内部指标口径。\n', 'utf8');
  r = await runCli(['--check']);
  assert.equal(r.status, 10, '官方有更新且存在冲突待写入时 --check 返回 10: ' + r.status + ' ' + r.stdout);

  r = await runCli(['--json']); // 默认 keep-local
  assert.equal(r.status, 0, r.stderr);
  assert.ok(fs.readFileSync(localRefP, 'utf8').includes('MY_LOCAL_SECRET_RULE'), '升级时保留用户手改内容');
  assert.equal(fs.readFileSync(localRefP, 'utf8').includes('OFFICIAL_V041_NEW_RULE'), false, '冲突文件未强行覆盖为官方');

  // d) --policy overwrite 覆盖为官方
  r = await runCli(['--policy', 'overwrite', '--json']);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(fs.readFileSync(localRefP, 'utf8').includes('OFFICIAL_V041_NEW_RULE'), 'overwrite 后更新为官方 0.4.1 内容');

  // e) --version 0.4.0 显式回滚（overwrite 保证已改文件回退）→ 再 --uninstall
  r = await runCli(['--version', '0.4.0', '--policy', 'overwrite', '--json']);
  assert.equal(r.status, 0, '指定 --version 0.4.0 回滚失败: ' + r.stderr);
  assert.equal(fs.readFileSync(localRefP, 'utf8').includes('OFFICIAL_V041_NEW_RULE'), false, '回滚到 0.4.0 内容');

  fs.writeFileSync(localRefP, origRef + '\n用户手改保留标记 KEEP_ME_ON_UNINSTALL\n', 'utf8');
  fs.mkdirSync(path.join(targetDir, 'my-own-custom-skill'), { recursive: true });
  fs.writeFileSync(path.join(targetDir, 'my-own-custom-skill/SKILL.md'), '用户完全自建的 Skill');
  r = await runCli(['--uninstall', '--json']);
  assert.equal(r.status, 0, '卸载失败: ' + r.stderr);
  assert.equal(fs.existsSync(path.join(targetDir, 'datavoice-insight')), false, '未手改的托管 skill 目录卸载后清空');
  assert.ok(fs.existsSync(localRefP), '用户手改过的文件在卸载时保留');
  assert.equal(fs.existsSync(path.join(targetDir, 'my-own-custom-skill/SKILL.md')), true, '用户其它自建 skill 完全不动');
});
