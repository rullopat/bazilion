// The parts of Chrome's extension API that Bazilion's extension uses
// (chrome-extension/background.js), for its `@ts-check`. Types only: the extension is plain
// JavaScript, copied as it is into the home (extension-files.ts), and nothing imports this at run
// time.

export interface DebuggeeTarget {
  tabId?: number
  targetId?: string
  /** A child target reached through the tab's session (flat sessions, Chrome 125). */
  sessionId?: string
}

export interface DebuggerTargetInfo {
  attached: boolean
  extensionId?: string
  id: string
  tabId?: number
  type: string
}

export interface ChromeEvent<Listener> {
  addListener(listener: Listener): void
}

export interface Tab {
  id?: number
  windowId: number
  /** -1 when the tab is in no group. */
  groupId: number
}

export interface TabGroupInfo {
  id: number
  title?: string
  windowId: number
}

export interface DownloadItem {
  id: number
  url: string
  finalUrl: string
  state: 'in_progress' | 'interrupted' | 'complete'
}

export interface ChromeApi {
  alarms: {
    create(name: string, info: { periodInMinutes: number }): Promise<void>
    onAlarm: ChromeEvent<(alarm: { name: string }) => void>
  }
  debugger: {
    attach(target: DebuggeeTarget, version: string): Promise<void>
    detach(target: DebuggeeTarget): Promise<void>
    getTargets(): Promise<DebuggerTargetInfo[]>
    sendCommand(target: DebuggeeTarget, method: string, params?: object): Promise<unknown>
    onEvent: ChromeEvent<(source: DebuggeeTarget, method: string, params?: object) => void>
    onDetach: ChromeEvent<(source: DebuggeeTarget, reason: string) => void>
  }
  downloads: {
    cancel(id: number): Promise<void>
    erase(query: { id: number }): Promise<number[]>
    removeFile(id: number): Promise<void>
    search(query: { id: number }): Promise<DownloadItem[]>
    onCreated: ChromeEvent<(item: DownloadItem) => void>
  }
  runtime: {
    id: string
    getURL(path: string): string
    onStartup: ChromeEvent<() => void>
  }
  tabGroups: {
    query(query: object): Promise<TabGroupInfo[]>
    update(groupId: number, properties: { title?: string; color?: string }): Promise<unknown>
  }
  tabs: {
    create(properties: { active: boolean; url: string; windowId?: number }): Promise<Tab>
    get(tabId: number): Promise<Tab>
    group(options: { tabIds: number[]; groupId?: number }): Promise<number>
    move(tabId: number, properties: { windowId: number; index: number }): Promise<unknown>
    remove(tabId: number): Promise<void>
    update(tabId: number, properties: { active: boolean }): Promise<Tab | undefined>
    onRemoved: ChromeEvent<(tabId: number) => void>
  }
  webNavigation: {
    onCreatedNavigationTarget: ChromeEvent<
      (details: { sourceTabId: number; tabId: number; url: string }) => void
    >
  }
  windows: {
    create(properties: { focused: boolean; url: string }): Promise<{ tabs?: Tab[] }>
    getLastFocused(query: { windowTypes: ['normal'] }): Promise<{ id?: number }>
    update(windowId: number, properties: { focused: boolean }): Promise<unknown>
  }
}
