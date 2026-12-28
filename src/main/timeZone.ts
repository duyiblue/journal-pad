/**
 * 让主进程按系统现在的时区算本地日期。
 *
 * 系统换了时区（带着电脑到了另一个地方），界面那边 Chromium 会马上跟上；主进程的 Date 却一直停在启动时的时区，
 * 重新打开程序才变（electron/electron#33723，45.4.1 上仍然如此）。不管它的话，不退出程序就飞到别处，
 * 新建的文章日期还是出发地的，可能差一天。
 *
 * 所以主进程里凡是要从物理时间算“本地哪一天、几点”的操作，开始时都先调用它（约 0.02 毫秒）；
 * 在循环里算很多个日期的，循环之前调用一次就够了。
 */
export function refreshTimeZone(): void {
  // Node 在环境变量 TZ 被改动（删掉一个本来就没有的也算）时，会让 Date 重新去取时区。值保持原样，只要它这个作用。
  const { TZ } = process.env;
  if (TZ === undefined) delete process.env.TZ;
  else process.env.TZ = TZ;
}
