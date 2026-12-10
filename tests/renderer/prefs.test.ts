import { afterEach, expect, it } from 'vitest';
import { DEFAULT_PREFS } from '../../src/shared/types';
import { bootRenderer, type Rig } from './harness';

let rig: Rig | undefined;
afterEach(async () => {
  await rig?.dispose();
  rig = undefined;
});

it('连着改两次偏好：先到的答复不会把后一次的改动盖回去（界面不会先退回旧值、再跳回来）', async () => {
  rig = await bootRenderer();
  const { main, actions, store, getState } = rig;
  /** 界面上这两项先后变成过哪些值。 */
  const seen: string[] = [];
  const unsubscribe = store.useStore.subscribe((s) => {
    const now = `${s.prefs.sidebarWidth}/${s.prefs.listWidth}`;
    if (seen.at(-1) !== now) seen.push(now);
  });

  // 同一项连着改两次。双击分隔线时手抖一下就是这样：先是拖出来的 213，紧接着恢复默认宽度
  actions.updatePrefs({ sidebarWidth: 213 });
  actions.updatePrefs({ sidebarWidth: DEFAULT_PREFS.sidebarWidth });
  await main.settle();
  expect(seen).toEqual([`213/${DEFAULT_PREFS.listWidth}`, `${DEFAULT_PREFS.sidebarWidth}/${DEFAULT_PREFS.listWidth}`]);
  expect(getState().prefs).toEqual(main.prefs);
  expect(main.prefs).toEqual(DEFAULT_PREFS);

  // 连着改不同的两项：第一项的答复里还没有第二项的改动，不能照它写回去
  seen.length = 0;
  actions.updatePrefs({ sidebarWidth: 260 });
  actions.updatePrefs({ listWidth: 380 });
  await main.settle();
  unsubscribe();
  expect(seen).toEqual([`260/${DEFAULT_PREFS.listWidth}`, '260/380']);
  expect(getState().prefs).toEqual(main.prefs);
  expect(main.prefs).toMatchObject({ sidebarWidth: 260, listWidth: 380 });
  expect(main.reported).toEqual([]);
});
