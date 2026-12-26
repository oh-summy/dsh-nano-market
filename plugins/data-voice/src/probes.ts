// 测试连接 + prereq 检查框架（Plan 1 Task 5；云源 Plan 2 复用本框架：
// prereq 缺失时 detail 给「检查命令 + 安装引导」，由宿主 UI 呈现，插件绝不静默安装——设计 §8）。
import { DatabaseSync } from 'node:sqlite';
import { stat } from 'node:fs/promises';
import type { SourceConfig } from './types.js';

export interface ProbeResult {
  ok: boolean;
  /** 人类可读结论（ok=为什么可用；!ok=缺什么/怎么修）。 */
  detail: string;
}

export async function probeSource(cfg: SourceConfig): Promise<ProbeResult> {
  switch (cfg?.kind) {
    case 'demo': {
      // 内置示例 = 包内 assets/demo，开箱恒 ok；仅自定义 demoRoot 时做存在性检查
      const root = cfg.params?.demoRoot;
      if (!root) return { ok: true, detail: '内置示例数据（包内 CSV），开箱可用' };
      const s = await stat(root).catch(() => null);
      return s
        ? { ok: true, detail: '示例目录存在且可读: ' + root }
        : { ok: false, detail: 'demoRoot 不存在或不可读: ' + root };
    }
    case 'local': {
      const root = cfg.params?.rootPath;
      if (!root) return { ok: false, detail: '缺 params.rootPath（本地文件夹或文件路径）' };
      const s = await stat(root).catch(() => null);
      if (!s) return { ok: false, detail: 'rootPath 不存在或不可读: ' + root };
      return { ok: true, detail: (s.isDirectory() ? '目录' : '文件') + '存在且可读: ' + root };
    }
    case 'sqlite': {
      const dbPath = cfg.params?.dbPath;
      if (!dbPath) return { ok: false, detail: '缺 params.dbPath（本地 SQLite 文件路径）' };
      try {
        const db = new DatabaseSync(dbPath, { readOnly: true });
        db.close();
        return { ok: true, detail: '只读连接成功: ' + dbPath };
      } catch (error) {
        return { ok: false, detail: '只读连接失败（文件缺失或不是 SQLite 库）: ' + (error as Error).message };
      }
    }
    default:
      // 云源属 Plan 2：prereq 检查框架在此复用（CLI 名/检查命令/安装引导）
      return { ok: false, detail: '云源 ' + cfg?.kind + ' 一期未实现（Plan 2），暂不可用' };
  }
}
