/**
 * preload：页面与主进程之间唯一的通道。
 * 页面运行在沙箱里，拿不到 Node，也拿不到 ipcRenderer 本身，只能用这里暴露的三个函数。
 */

import { contextBridge, ipcRenderer } from 'electron';
import { IPC_EVENT, IPC_FLUSH_DONE, IPC_INVOKE, type Bridge, type EventName } from '../shared/api';

type Listener = (payload: unknown) => void;
const listeners = new Map<string, Set<Listener>>();

ipcRenderer.on(IPC_EVENT, (_event, name: string, payload: unknown) => {
  const set = listeners.get(name);
  if (!set) return;
  for (const fn of [...set]) {
    try {
      fn(payload);
    } catch {
      /* 页面里的监听器出错不应影响其它监听器 */
    }
  }
});

const bridge: Bridge = {
  invoke: (method, args) => ipcRenderer.invoke(IPC_INVOKE, method, args),
  on: (event: EventName, listener: (payload: never) => void) => {
    let set = listeners.get(event);
    if (!set) {
      set = new Set();
      listeners.set(event, set);
    }
    const fn = listener as Listener;
    set.add(fn);
    return () => {
      set.delete(fn);
    };
  },
  flushDone: (token, unsynced) => ipcRenderer.send(IPC_FLUSH_DONE, token, unsynced === true),
};

contextBridge.exposeInMainWorld('journalPad', bridge);
