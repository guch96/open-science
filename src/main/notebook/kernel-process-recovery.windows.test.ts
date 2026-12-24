import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { inspectWindowsChildJobProcessIds, spawnWindowsOwnedProcess } from '../process-tree-windows'
import * as windowsProcessQuery from '../windows-process-query'
import { KernelProcessLifecycleOwner } from './kernel-process-lifecycle.windows-posix'
import { inspectWindowsJob, readWindowsJobScope } from './kernel-process-recovery.windows'
import { healthyNotebookMemoryPolicy } from './memory-policy.test-support'
import { NotebookRuntimeService } from './runtime-service'

const scope = { laneKey: 'old-session', processKey: 'python:default-python', kernelEpochId: 'old' }

describe.runIf(process.platform === 'win32')('Windows Notebook Job recovery', () => {
  let root: string
  afterEach(async () => {
    vi.restoreAllMocks()
    await rm(root, { recursive: true, force: true })
  })

  it('rejects a duplicate Job before user code and cancels an unactivated host', async () => {
    root = await mkdtemp(join(tmpdir(), 'notebook-job-'))
    const owner = new KernelProcessLifecycleOwner({ storageRoot: root })
    const intent = owner.beginSpawn(scope, undefined, undefined, true, await readWindowsJobScope())
    const name = intent.record.windowsJobName!
    const options = { cwd: root, env: process.env, stdio: 'pipe' as const }
    const sentinel = 'require("node:fs").writeFileSync("executed", "yes")'
    const existing = spawnWindowsOwnedProcess(
      name,
      process.execPath,
      ['-e', 'process.stdin.resume()'],
      options
    )
    const exited = once(existing, 'exit')
    try {
      expect(() =>
        spawnWindowsOwnedProcess(name, process.execPath, ['-e', sentinel], options)
      ).toThrow('Create exclusive Job')
      owner.abandonSpawn(intent)
      expect(owner.hasReceipts()).toBe(false)
      const pending = owner.beginSpawn(
        scope,
        undefined,
        undefined,
        true,
        await readWindowsJobScope()
      )
      const reopened = new KernelProcessLifecycleOwner({ storageRoot: root })
      await reopened.ensureReady()
      const host = spawnWindowsOwnedProcess(
        pending.record.windowsJobName!,
        process.execPath,
        [
          join(__dirname, '../../../resources/notebook/kernel_process_host.js'),
          pending.path,
          pending.record.receiptId,
          process.execPath,
          '-e',
          sentinel
        ],
        options
      )
      expect((await once(host, 'exit'))[0]).toBe(125)
      expect(existsSync(join(root, 'executed'))).toBe(false)
      expect(inspectWindowsChildJobProcessIds(existing)).toContain(existing.pid)
    } finally {
      existing.stdin.end()
      await exited
    }
  }, 30000)

  it('accepts a missing Job only within the recorded Local namespace', async () => {
    root = await mkdtemp(join(tmpdir(), 'notebook-job-'))
    const owner = new KernelProcessLifecycleOwner({ storageRoot: root })
    const current = await readWindowsJobScope()
    expect(current).toMatch(/^[0-9a-f]{64}$/)
    const intent = owner.beginSpawn(scope, undefined, undefined, true, current)
    const name = intent.record.windowsJobName!
    expect(await inspectWindowsJob(name, '0'.repeat(64))).toBe('windows-job-scope-mismatch')
    expect(await inspectWindowsJob(name + ';exit', current)).toBe('windows-job-unknown')
    const receipt = owner.recordSpawned(intent, { pid: 4242 })
    await new KernelProcessLifecycleOwner({ storageRoot: root }).ensureReady()
    expect(existsSync(receipt.path)).toBe(false)
  }, 30000)

  it('requires matching terminal proof and host exit for a missing unscoped Job', async () => {
    root = await mkdtemp(join(tmpdir(), 'notebook-job-'))
    const owner = new KernelProcessLifecycleOwner({ storageRoot: root })
    const path = join(root, '.open-science-process-tree-terminated-old.proof')
    const proof = { path, token: 'old', requestPath: path + '.request' }
    const intent = owner.beginSpawn(scope, undefined, proof, true)
    const receipt = owner.recordSpawned(intent, { pid: 4242 })
    const reopened = new KernelProcessLifecycleOwner({
      storageRoot: root,
      readWindowsBootObservation: async () => undefined
    })
    const host = vi.spyOn(windowsProcessQuery, 'windowsProcessStartTicks').mockReturnValue('123')
    const terminal = { version: 1, token: proof.token, processState: 'started-and-reaped' }
    await writeFile(path, JSON.stringify(terminal))
    await reopened.recover({ allowUnverifiedReceipts: true })
    expect(existsSync(receipt.path)).toBe(true)
    host.mockReturnValue(undefined)
    await writeFile(path, JSON.stringify({ ...terminal, token: 'wrong' }))
    await reopened.recover({ allowUnverifiedReceipts: true })
    expect(existsSync(receipt.path)).toBe(true)
    expect(existsSync(proof.requestPath)).toBe(false)
    await writeFile(path, JSON.stringify(terminal))
    await reopened.ensureReady()
    expect(existsSync(receipt.path)).toBe(false)
  }, 30000)

  it('admits one fresh-session install after an interrupted supervisor leaves a child and no terminal proof', async () => {
    root = await mkdtemp(join(tmpdir(), 'notebook-job-'))
    const owner = new KernelProcessLifecycleOwner({ storageRoot: root })
    const path = join(root, '.open-science-process-tree-terminated-interrupted.proof')
    const proof = { path, token: 'interrupted', requestPath: path + '.request' }
    await writeFile(
      path,
      JSON.stringify({ version: 1, token: proof.token, processState: 'termination-unknown' })
    )
    const intent = owner.beginSpawn(scope, undefined, proof, true, await readWindowsJobScope())
    const workload = `
      const fs = require('node:fs')
      setInterval(() => { if (fs.existsSync('finish')) process.exit(0) }, 20)
      setTimeout(() => process.exit(1), 25000)
    `
    const host = spawnWindowsOwnedProcess(
      intent.record.windowsJobName!,
      process.execPath,
      [
        '-e',
        `
        require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(workload)}],
          { stdio: 'ignore', windowsHide: true }).unref()
        process.exit(1)
      `
      ],
      { cwd: root, env: process.env, stdio: 'pipe' }
    )
    const receipt = owner.recordSpawned(intent, { pid: host.pid! })
    const installPackagesImpl = vi.fn(async () => ({ ok: true, needsRestart: false, log: '' }))
    const service = new NotebookRuntimeService({
      configRoot: root,
      dataRoot: root,
      projectId: 'default-project',
      memoryPolicy: healthyNotebookMemoryPolicy(),
      mirrorProbe: { probe: vi.fn().mockRejectedValue(new Error('offline')) },
      environmentStateTracker: {
        prepareRun: vi.fn(),
        captureCompletedRun: vi.fn(),
        inspectPackages: vi.fn(),
        markPackageMutationDirty: vi.fn().mockResolvedValue(undefined),
        refreshAfterPackageMutation: vi.fn().mockResolvedValue({ result: 'success' })
      },
      installPackagesImpl
    })
    try {
      await once(host, 'exit')
      await service.recoverInterruptedOperations()
      expect(existsSync(receipt.path)).toBe(true)
      expect(existsSync(path)).toBe(true)
      expect(installPackagesImpl).not.toHaveBeenCalled()
      await writeFile(join(root, 'finish'), '')
      await vi.waitFor(() => expect(inspectWindowsChildJobProcessIds(host)).toEqual([]))
      const result = await service.managePackages({
        projectId: 'default-project',
        sessionId: 'fresh-session',
        workspaceCwd: root,
        language: 'python',
        operation: 'install',
        packages: ['boltons==24.0.0']
      })
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true })
      expect(installPackagesImpl).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ environment: 'default-python', packages: ['boltons==24.0.0'] }),
        expect.any(Object)
      )
      expect(existsSync(receipt.path)).toBe(false)
      expect(existsSync(path)).toBe(false)
    } finally {
      host.kill()
      await service.dispose()
    }
  }, 30000)

  it('preserves the live kernel and its variables when a client reopens', async () => {
    root = await mkdtemp(join(tmpdir(), 'notebook-job-'))
    const owner = new KernelProcessLifecycleOwner({ storageRoot: root })
    const intent = owner.beginSpawn(scope, undefined, undefined, true, await readWindowsJobScope())
    const child = spawnWindowsOwnedProcess(
      intent.record.windowsJobName!,
      process.execPath,
      ['-e', 'let x=41;process.stdin.on("data",()=>console.log(++x));console.log(x)'],
      { cwd: root, env: process.env, stdio: 'pipe' }
    )
    const exited = once(child, 'exit')
    try {
      const receipt = owner.recordSpawned(intent, { pid: child.pid! })
      expect(String((await once(child.stdout, 'data'))[0]).trim()).toBe('41')
      const onRecoveryDeferred = vi.fn()
      const reopened = new KernelProcessLifecycleOwner({ storageRoot: root, onRecoveryDeferred })
      await reopened.recover({ allowUnverifiedReceipts: true })
      expect(existsSync(receipt.path)).toBe(true)
      expect(onRecoveryDeferred).toHaveBeenCalledWith(
        expect.objectContaining({ reason: 'active-process', probe: 'active' })
      )
      child.stdin.write('continue')
      expect(String((await once(child.stdout, 'data'))[0]).trim()).toBe('42')
    } finally {
      if (child.exitCode === null) child.stdin.end()
      await exited
    }
  }, 30000)
})
