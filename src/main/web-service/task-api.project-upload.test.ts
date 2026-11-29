import { mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { describe, expect, it, vi } from 'vitest'
import { createTaskCallerContext } from '../caller-context'
import { HeadlessTaskApi } from './task-api'
import type { UploadProjectFileResult } from '../../shared/project-files'

const request = {
  projectId: 'project-1',
  sessionId: 'session-1',
  sourcePath: '/tmp/input.csv',
  requestId: 'upload-request-1'
}
const result: UploadProjectFileResult = {
  projectId: request.projectId,
  sessionId: request.sessionId,
  requestId: request.requestId,
  operationId: request.requestId,
  source: 'upload',
  sourceFileId: 'file-1',
  sourceVersionId: 'version-1',
  name: 'input.csv',
  sizeBytes: 10,
  checksum: 'a'.repeat(64),
  status: 'completed'
}
// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
const createApi = async (uploadFile = vi.fn(async () => result)) => ({
  uploadFile,
  api: new HeadlessTaskApi(
    {
      commands: { commandNames: () => [], invoke: async () => undefined },
      agent: {} as never,
      controls: {
        specialists: { resolve: async () => ({ id: 'unused' }) },
        projectFiles: {
          listFiles: vi.fn(),
          readFile: vi.fn(),
          uploadFile
        }
      }
    },
    { submissionRoot: await mkdtemp(join(tmpdir(), 'project-upload-task-')) }
  )
})

describe('HeadlessTaskApi project upload', () => {
  it('deduplicates concurrent and completed requests by requestId', async () => {
    const { api, uploadFile } = await createApi()
    const caller = createTaskCallerContext({ authenticatedLocalBearer: true })
    const call = (): Promise<UploadProjectFileResult> =>
      api.runWithCallerContext(caller, () => api.uploadProjectFile(request))
    expect(await Promise.all([call(), call()])).toEqual([result, result])
    expect(await call()).toEqual(result)
    expect(uploadFile).toHaveBeenCalledTimes(1)
  })

  it('rejects requestId reuse with different request details', async () => {
    const { api } = await createApi()
    const caller = createTaskCallerContext({ authenticatedLocalBearer: true })
    await api.runWithCallerContext(caller, () => api.uploadProjectFile(request))
    await expect(
      api.runWithCallerContext(caller, () =>
        api.uploadProjectFile({ ...request, sourcePath: '/tmp/other.csv' })
      )
    ).rejects.toMatchObject({ code: 'request_id_conflict' })
  })

  it('rejects unknown input fields before the upload owner is called', async () => {
    const { api, uploadFile } = await createApi()
    await expect(
      api.runWithCallerContext(createTaskCallerContext({ authenticatedLocalBearer: true }), () =>
        api.uploadProjectFile({ ...request, fileContents: 'not an accepted field' })
      )
    ).rejects.toMatchObject({ code: 'invalid_request' })
    expect(uploadFile).not.toHaveBeenCalled()
  })

  it('requires authenticated local bearer authority for uploads and status', async () => {
    const { api, uploadFile } = await createApi()
    for (const caller of [
      createTaskCallerContext(),
      createTaskCallerContext({ location: 'remote', authenticatedLocalBearer: true })
    ]) {
      await expect(
        api.runWithCallerContext(caller, () => api.uploadProjectFile(request))
      ).rejects.toMatchObject({ code: 'task_relay_required' })
      await expect(
        api.runWithCallerContext(caller, () => api.getProjectFileUpload(request.requestId))
      ).rejects.toMatchObject({ code: 'task_relay_required' })
    }
    expect(uploadFile).not.toHaveBeenCalled()
  })
})
