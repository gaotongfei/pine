import { homedir } from 'node:os'
import { join } from 'node:path'

const pine = join(homedir(), '.pine')
export const agentDir = join(pine, 'agent')
export const chatDir = join(pine, 'chats')
export const sessionsDir = join(pine, 'sessions')
export const archiveFile = join(pine, 'archived-sessions.json')
export const worktreesDir = join(pine, 'worktrees')
export const worktreeRootsDir = join(pine, 'worktree-roots')
