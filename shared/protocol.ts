import type { AuthPrompt, AuthType } from '@earendil-works/pi-ai'

export type Folder = string | null

// Pine IDs keep their origin and mode even when the session directory is shared with Pi.
export const pineSessionKind = (id: string) => /^pine-(chat|ask|task)-[\da-f-]{36}$/.exec(id)?.[1]
// Keep the original Ask prefix so saved project chats stay read-only across reloads.
export const isProjectChat = (id: string) => pineSessionKind(id) === 'ask'
export const isSideChat = (id: string) => /^pine-side-[\da-f-]{36}$/.test(id)

export interface FileRequest { id: string; href: string }

export type FilePreview = { path: string; unavailable: string } | {
  path: string
  line?: number
  firstLine: number
  totalLines: number
  lines: string[]
}

export interface MessageSource {
  messageId?: string // Pi session entry ID, assigned on message_end.
  streamId?: string // Identifies a reply selected before Pi assigned its entry ID.
}

export interface SideAnchor extends MessageSource {
  parentId: string
  message: number // Display ordinal, also used by older saved anchors without IDs.
  role: 'user' | 'assistant'
  start: number // UTF-16 offset in the rendered message, not the Markdown source.
  text: string
}

export interface Thread {
  id: string
  cwd: Folder
  title: string
  updated: number
  side?: SideAnchor
}

export interface Model {
  key: string
  name: string
  provider: string
  levels: string[]
  images: boolean
}

export interface AccountProvider {
  id: string
  name: string
  oauth?: string
  apiKey?: string
  stored: boolean
  status?: string
}

export interface AccountChange {
  id: string
  provider: string
  method: AuthType | 'disconnect'
}

export interface LoginLink { index: number; label: string }
export interface LoginUpdate {
  type: 'login'
  id: string
  prompt?: AuthPrompt & { step: number }
  browser?: LoginLink & { instructions?: string; code?: string }
  info?: { message: string; links: LoginLink[] }
  progress?: string
}

export interface Catalog {
  models: Model[]
  providers: AccountProvider[]
  defaultModel?: string
  defaultLevel: string
  version: string
  warning?: string
}

export const ASK_USER = 'ask_user'

export interface Question {
  requestId: string
  text: string
  options: string[]
}

export type Line =
  | (MessageSource & { role: 'user' | 'assistant' | 'note'; text: string; images?: string[]; timestamp?: number })
  | {
      role: 'tool'; callId: string; name: string; args: string; output?: string; diff?: string; failed?: boolean
      clarification?: { question: string; answer: string | null }
    }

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
  side?: SideAnchor & { prefix: string } // Rendered text before the selection, even if the reply is still streaming.
  newWorktree?: boolean // First send only; cwd is the source until the worktree update.
  text: string
  model: string
  level: string
  attachments: Attachment[]
}

export type Update = { id: string } & (
  | { type: 'delta'; text: string; streamId?: string }
  | { type: 'status'; text: string }
  | { type: 'title'; text: string }
  | { type: 'nextStep'; text: string; replyAt: number }
  | { type: 'worktree'; cwd: string; project: Project }
  | { type: 'branch'; worktree: string; branch: string }
  | { type: 'queue'; steering: string[]; followUp: string[] }
  | { type: 'question'; question: Question | null }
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

// A first send updates the timestamp before setup succeeds or a user message is delivered.
export const isStartedCodingTask = (task: Thread & { lines?: Line[] }) =>
  task.updated > 0 && !!task.cwd && pineSessionKind(task.id) === 'task' && !!task.lines?.some(line => line.role === 'user')

export interface CommitTarget {
  branch: string
  head: string | null
  tree: string
  staged: boolean
}

export interface PushTarget {
  remote: string
  branch: string
  head: string
  count: number
  revision: string // Pins the remote destination and comparison without exposing its URL.
}

export interface PullRequestTarget {
  status: 'Create'
  repository: string // GitHub owner/name, never a Git remote URL.
  branch: string
  base: string
  head: string
  baseOid: string
  pushed: boolean
  browser: boolean
}

export type PullRequestAction =
  | { status: 'Open' | 'Draft' | 'Merged' | 'Closed'; number: number; title: string; url: string }
  | PullRequestTarget

export interface PullRequestText {
  title: string
  description: string
}

export interface GitAction {
  cwd: string
  action: 'switch' | 'create' | 'addTree' | 'removeTree'
  value: string
  expectedBranch?: string // Fail closed if the archived worktree has since switched branches.
}

// The browser never receives provider credentials or Pi session file paths.
export interface API {
  catalog: [null | 'background' | 'refresh', Catalog]
  account: [AccountChange, boolean]
  answerLogin: [{ id: string; step: number; value: string }, void]
  openLoginLink: [{ id: string; index: number }, void]
  cancelLogin: [string, void]
  list: [null, Thread[]]
  readArchive: [null, string[]]
  updateArchive: [{ id: string; archived: boolean } | { merge: string[] }, string[]]
  projects: [string[], Record<string, Project>]
  history: [{ id: string; version?: string }, History | null]
  openWebLink: [string, void]
  openHtmlFile: [FileRequest, void]
  previewFile: [FileRequest, FilePreview]
  revealFile: [FileRequest, void]
  // Additional sends acknowledge with null. Only the original request completes the run.
  prompt: [Prompt, { stopped: boolean; title?: string; version?: string } | null]
  answer: [{ id: string; requestId: string; text: string | null }, void] // null skips without answering.
  stop: [string, void]
  git: [string, Repository | null]
  previewCommit: [{ id: string }, { target: CommitTarget; files: Change[] }]
  generateCommitMessage: [{ id: string; target: CommitTarget; model: string }, string]
  quickCommit: [{ id: string; target: CommitTarget; message: string }, void]
  pushStatus: [{ id: string; branch: string }, PushTarget | null]
  pushBranch: [{ id: string; target: PushTarget }, void]
  pullRequest: [Pick<Repository, 'root' | 'branch'> & { taskId?: string }, PullRequestAction | null]
  openPullRequest: [string, void]
  generatePullRequest: [{ id: string; target: PullRequestTarget; model: string }, PullRequestText]
  createPullRequest: [{ id: string; target: PullRequestTarget } & PullRequestText, void]
  patch: [{ cwd: string; path: string }, string]
  manage: [GitAction, string]
}
