import { describe, expect, it, vi } from 'vitest'
import {
  materializeSessionConversationGraph,
  type PersistedChatSession
} from '../../shared/session-persistence'
import type {
  NotebookBackgroundRunReceipt,
  NotebookBackgroundRunResult
} from '../../shared/notebook'
import { createTaskCallerContext } from '../caller-context'
import type { ApplicationCommandByNameDispatcher } from '../application-command-composition-contract'
import { HeadlessTaskApi } from './task-api'

const session = (overrides: Partial<PersistedChatSession> = {}): PersistedChatSession =>
  materializeSessionConversationGraph({
    id: 'session-1',
    projectId: 'project-1',
    title: 'Notebook task',
    cwd: '/workspace/session-1',
    status: 'idle',
    createdAt: 1,
    updatedAt: 1,
    messages: [
      {
        id: 'prompt-1',
        role: 'user',
        content: 'Prepare the data.',
        status: 'complete',
        eventIds: [],
        createdAt: 1,
        updatedAt: 1
      }
    ],
    ...overrides
  })

const commands = (current: PersistedChatSession): ApplicationCommandByNameDispatcher => ({
  commandNames: () => [],
  invoke: async (name) => {
    if (name === 'sessions:load-one') return current
    if (name === 'sessions:load-all') return { sessions: [current] }
    throw new Error(`Unexpected command: ${name}`)
  }
})

const receipt: NotebookBackgroundRunReceipt = {
  runId: 'run-1',
  executionType: 'python-notebook-run',
  projectId: 'project-1',
  sessionId: 'session-1',
  status: 'queued',
  acceptedAt: 2,
  lifecycleScope: 'app-process',
  submissionIdentity: 'notebook-request-1'
}

describe('HeadlessTaskApi Notebook execution', () => {
  it('binds a direct execution to the writable active branch and durable request ID', async () => {
    const current = session()
    const branchId = current.conversationGraph!.frames[0]!.activeBranchId
    const executeBackground = vi.fn(async (): Promise<NotebookBackgroundRunReceipt> => receipt)
    const api = new HeadlessTaskApi({
      commands: commands(current),
      agent: {} as never,
      notebook: { executeBackground, getBackgroundRun: vi.fn() } as never
    })

    await api.runWithCallerContext(
      createTaskCallerContext({ authenticatedLocalBearer: true }),
      () =>
        api.executeNotebook('notebook-request-1', {
          projectId: current.projectId,
          sessionId: current.id,
          branchId,
          language: 'python',
          code: 'x = 41'
        })
    )

    expect(executeBackground).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: current.projectId,
        sessionId: current.id,
        workspaceCwd: current.cwd,
        branchId,
        code: 'x = 41',
        language: 'python',
        executionInvocationId: 'notebook-request-1',
        background: true,
        source: 'agent',
        inputKind: 'cell'
      })
    )
  })

  it('rejects read-only Sessions and branch changes before starting execution', async () => {
    const current = session({ packageOrigin: {} as never })
    const executeBackground = vi.fn()
    const api = new HeadlessTaskApi({
      commands: commands(current),
      agent: {} as never,
      notebook: { executeBackground, getBackgroundRun: vi.fn() } as never
    })
    const caller = createTaskCallerContext({ authenticatedLocalBearer: true })
    const branchId = current.conversationGraph!.frames[0]!.activeBranchId

    await expect(
      api.runWithCallerContext(caller, () =>
        api.executeNotebook('request-1', {
          projectId: current.projectId,
          sessionId: current.id,
          branchId,
          language: 'r',
          code: 'x <- 1'
        })
      )
    ).rejects.toMatchObject({ code: 'session_read_only' })

    await expect(
      api.runWithCallerContext(caller, () =>
        api.executeNotebook('request-2', {
          projectId: current.projectId,
          sessionId: current.id,
          branchId: 'stale-branch',
          language: 'r',
          code: 'x <- 1'
        })
      )
    ).rejects.toMatchObject({ code: 'session_read_only' })
    expect(executeBackground).not.toHaveBeenCalled()

    const writable = session()
    const writableApi = new HeadlessTaskApi({
      commands: commands(writable),
      agent: {} as never,
      notebook: { executeBackground, getBackgroundRun: vi.fn() } as never
    })
    await expect(
      writableApi.runWithCallerContext(caller, () =>
        writableApi.executeNotebook('request-3', {
          projectId: writable.projectId,
          sessionId: writable.id,
          branchId: 'stale-branch',
          language: 'r',
          code: 'x <- 1'
        })
      )
    ).rejects.toMatchObject({ code: 'session_branch_conflict' })
  })

  it('looks up the original request without creating a replacement execution', async () => {
    const current = session()
    const branchId = current.conversationGraph!.frames[0]!.activeBranchId
    const result = { receipt, run: { runId: 'run-1' } } as unknown as NotebookBackgroundRunResult
    const getBackgroundRun = vi.fn(async () => result)
    const api = new HeadlessTaskApi({
      commands: commands(current),
      agent: {} as never,
      notebook: { executeBackground: vi.fn(), getBackgroundRun } as never
    })

    await expect(
      api.runWithCallerContext(createTaskCallerContext({ authenticatedLocalBearer: true }), () =>
        api.getNotebookRun({
          projectId: current.projectId,
          sessionId: current.id,
          branchId,
          requestId: 'notebook-request-1'
        })
      )
    ).resolves.toBe(result)
    expect(getBackgroundRun).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: current.projectId,
        sessionId: current.id,
        workspaceCwd: current.cwd,
        branchId,
        submissionIdentity: 'notebook-request-1'
      })
    )
  })
})
