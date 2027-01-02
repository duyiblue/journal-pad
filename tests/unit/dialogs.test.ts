/** 系统的存储面板（main/app/dialogs.ts）：测试里弹不出真的，用假的 electron 核对怎样读它的答复。 */

import { EventEmitter } from 'node:events';
import type { BrowserWindow } from 'electron';
import { expect, it, vi } from 'vitest';
import { pickImageSavePath, pickSavePath } from '../../src/main/app/dialogs';

const showSaveDialog = vi.hoisted(() => vi.fn());
vi.mock('electron', () => ({ app: { getPath: () => '/文稿' }, dialog: { showSaveDialog } }));

it('存储面板开着时关窗口、退出程序：系统收走了它，不算选好了——Electron 报的是选好了，带着面板里现成的名字', async () => {
  const win = Object.assign(new EventEmitter(), { isDestroyed: () => false }) as unknown as BrowserWindow;
  const answer = { canceled: false, filePath: '/文稿/日记.jp' };
  for (const pick of [() => pickSavePath(win, { title: '另存为' }), () => pickImageSavePath(win, '图片.png')]) {
    showSaveDialog.mockImplementationOnce(async () => {
      win.emit('close', {} as never);
      return answer;
    });
    expect(await pick()).toBeNull();
    // 那次没关成（例如“要保存吗”里点了取消）：之后真的选好了的，照常
    showSaveDialog.mockResolvedValueOnce(answer);
    expect(await pick()).toBe(answer.filePath);
    expect(win.listenerCount('close')).toBe(0);
  }
});
