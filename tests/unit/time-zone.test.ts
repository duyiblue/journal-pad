/**
 * 程序开着的时候系统换了时区：主进程算出来的本地日期要跟着换（见 src/main/timeZone.ts）。
 *
 * 换时区由另一个线程来做：它改的是整个进程的 TZ，但只有它自己的 Date 会知道，这个线程的 Date 还停在原来的时区——
 * 和系统换了时区之后主进程的处境一样。
 */

import { readdir } from 'node:fs/promises';
import { SHARE_ENV, Worker } from 'node:worker_threads';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { FileSession } from '../../src/main/fileSession';
import { refreshTimeZone } from '../../src/main/timeZone';
import { Vault } from '../../src/main/vault';
import { toLocalStamp } from '../../src/shared/time';
import { doc, makeTempEnv } from './helpers';

const BEIJING = 'Asia/Shanghai';
const LOS_ANGELES = 'America/Los_Angeles';
/** 北京 12 月 10 日上午 10 点，洛杉矶 12 月 9 日傍晚 6 点。 */
const NOW = Date.UTC(2026, 11, 10, 2);
const HOUR = 3600_000;

async function travelTo(zone: string): Promise<void> {
  const worker = new Worker(`process.env.TZ = ${JSON.stringify(zone)}`, { eval: true, env: SHARE_ENV });
  await new Promise((resolve, reject) => worker.once('exit', resolve).once('error', reject));
}

const original = process.env.TZ;
beforeEach(() => {
  process.env.TZ = BEIJING;
  toLocalStamp(NOW); // Date 要用过一次，才会记住自己的时区
});
afterEach(() => {
  if (original === undefined) delete process.env.TZ;
  else process.env.TZ = original;
});

it('不去管它的话，Date 一直停在原来的时区；refreshTimeZone 让它跟上，TZ 的值不变', async () => {
  await travelTo(LOS_ANGELES);
  expect(toLocalStamp(NOW)).toBe('2026-12-10T10:00:00');
  refreshTimeZone();
  expect(toLocalStamp(NOW)).toBe('2026-12-09T18:00:00');
  expect(process.env.TZ).toBe(LOS_ANGELES);

  delete process.env.TZ;
  refreshTimeZone();
  expect('TZ' in process.env).toBe(false);
});

it('新文章的固有时间按现在的时区；已有的文章不变；指定了固有时间的照指定的', async () => {
  const v = Vault.createEmpty(NOW);
  const categoryId = v.addCategory('日记', NOW).id;
  const before = v.createArticle({ categoryId }, NOW);
  await travelTo(LOS_ANGELES);
  const after = v.createArticle({ categoryId }, NOW);
  expect(before.inherent).toBe('2026-12-10T10:00:00');
  expect(after.inherent).toBe('2026-12-09T18:00:00');
  expect(after.createdAt).toBe(before.createdAt);
  expect(v.getMeta(before.id).inherent).toBe('2026-12-10T10:00:00');
  await travelTo(BEIJING);
  expect(v.createArticle({ categoryId, inherent: '2020-01-01T08:00:00' }, NOW).inherent).toBe('2020-01-01T08:00:00');
  expect(v.createArticle({ categoryId }, NOW).inherent).toBe('2026-12-10T10:00:00');
});

it('“按写作日”的统计和界面用同一个时区', async () => {
  const v = Vault.createEmpty(NOW);
  const { id } = v.createArticle({ categoryId: v.addCategory('日记', NOW).id, doc: doc('今天天气很好') }, NOW);
  expect(v.writingLog([id]).map((d) => d.day)).toEqual(['2026-12-10']);
  await travelTo(LOS_ANGELES);
  expect(v.writingLog([id]).map((d) => d.day)).toEqual(['2026-12-09']);
});

it('精简旧版本时按现在的时区分日子', async () => {
  const v = Vault.createEmpty(NOW);
  const { id } = v.createArticle({ categoryId: v.addCategory('日记', NOW).id, doc: doc('1') }, NOW);
  // 北京同一天的上午 10 点和晚上 10 点，在洛杉矶是前后两天
  for (const [i, hours] of [12, 24].entries()) {
    v.prepareSave(NOW + hours * HOUR - 1, 'test').commit();
    v.updateArticle(id, { doc: doc(String(i + 2)) }, NOW + hours * HOUR);
  }
  await travelTo(LOS_ANGELES);
  v.prepareSave(NOW + 60 * 24 * HOUR, 'test').commit();
  expect(v.getHistory(id).versions.map((x) => x.t)).toEqual([NOW, NOW + 12 * HOUR]);
});

it('每天一份的备份按现在的时区算是哪一天', async () => {
  const t = await makeTempEnv();
  try {
    t.clock.now = NOW;
    const s = await FileSession.create(t.file(), 'correct-horse-battery', t.env);
    s.vault.addCategory('日记', NOW);
    await travelTo(LOS_ANGELES);
    await s.save();
    const names = await readdir(s.backupDir).catch(() => []);
    expect(names.join()).toContain('2026-12-09');
    await s.close('discard');
  } finally {
    await t.cleanup();
  }
});
