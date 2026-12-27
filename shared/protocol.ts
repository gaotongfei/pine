export type Folder = string | null

// Keep the original Ask prefix so saved project chats stay read-only across reloads.
export const isProjectChat = (id: string) => id.startsWith('pine-ask-')

export interface Thread {
  id: string
  cwd: Folder
  title: string
  updated: number
  pine: boolean
}

export interface Model {
  key: string
  name: string
  provider: string
  levels: string[]
  images: boolean
}

export interface Catalog {
  models: Model[]
  defaultModel?: string
  defaultLevel: string
  version: string
}

export type Line =
  | { role: 'user' | 'assistant' | 'note'; text: string; images?: string[] }
  | { role: 'tool'; callId: string; name: string; args: string; output?: string; diff?: string; failed?: boolean }

export interface History {
  version: string
  lines: Line[]
  model?: string
  level?: string
}

export interface Attachment {
  name: string
  mime: string
  content: string // Plain text or image base64, never a path to be opened by the bridge.
}

export type SendMode = 'steer' | 'interrupt' | 'queue'

export interface Prompt {
  id: string
  cwd: Folder
  mode?: SendMode
  newWorktree?: boolean // First send only; cwd is the source until the worktree update.
  text: string
  model: string
  level: string
  attachments: Attachment[]
}

export type Update = { id: string } & (
  | { type: 'delta'; text: string }
  | { type: 'status'; text: string }
  | { type: 'title'; text: string }
  | { type: 'worktree'; cwd: string; project: Project }
  | { type: 'queue'; steering: string[]; followUp: string[] }
  | { type: 'line'; line: Line }
)

export interface Change {
  path: string
  status: string
}

// Display metadata only. Thread.cwd remains the agent's actual working directory.
export interface Project {
  root: string
  worktree?: string
  branch?: string
}

export interface Repository {
  root: string
  branch: string
  hasHead: boolean
  branches: string[]
  trees: { path: string; branch: string }[]
  changes: Change[]
}

export type PullRequestAction =
  | { status: 'Open' | 'Draft' | 'Merged' | 'Closed'; number: number; title: string; url: string }
  | { status: 'Create'; base: string; pushed: boolean; url: string }

export interface GitAction {
  cwd: string
  action: 'switch' | 'create' | 'addTree' | 'removeTree'
  value: string
  expectedBranch?: string // Fail closed if the archived worktree has since switched branches.
}

// The browser never receives provider credentials or Pi session file paths.
export interface API {
  catalog: [null, Catalog]
  list: [null, Thread[]]
  projects: [string[], Record<string, Project>]
  history: [{ id: string; version?: string }, History | null]
  // Additional sends acknowledge with null. Only the original request completes the run.
  prompt: [Prompt, { stopped: boolean; title?: string; version?: string } | null]
  stop: [string, void]
  git: [string, Repository | null]
  pullRequest: [Pick<Repository, 'root' | 'branch'>, PullRequestAction | null]
  openPullRequest: [string, void]
  patch: [{ cwd: string; path: string }, string]
  manage: [GitAction, string]
}
