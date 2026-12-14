import { expect, type Page } from '@playwright/test'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { KernelProcessLifecycleOwner } from '../../src/main/notebook/kernel-process-lifecycle.windows-posix'
import { createRootNotebookLane, notebookLaneKey } from '../../src/main/notebook/lane-identity'
import { test } from '../fixtures/electron-app'
import { kernelRecoveryRequest } from '../fixtures/kernel-fence.mjs'
import { createProject, sendPrompt } from './helpers'

const mode = process.env.OPEN_SCIENCE_E2E_FOLDER_PERMISSIONS
test.skip(process.platform !== 'win32' || !mode, 'Opt-in Windows folder permission certification.')
test.setTimeout(300_000)

const roots = (page: Page): Promise<import('../../src/shared/local-fs').GrantedLocalRoot[]> =>
  page.evaluate(() => window.api.localFs.listGrantedRoots())

const openFiles = async (page: Page): Promise<void> => {
  const filter = page.getByRole('button', { name: 'Filter project files' })
  if (!(await filter.isVisible()))
    await page.getByRole('button', { name: 'Files', exact: true }).click()
  await filter.click()
  await expect(page.getByTestId('add-local-folder')).toBeVisible()
}

const openComposer = async (page: Page): Promise<void> => {
  await page.getByTestId('composer-plus-trigger').click()
  await page.getByTestId('composer-your-files-trigger').hover()
  await expect(page.getByTestId('your-files-grant-folder')).toBeVisible()
}

const choose = async (page: Page, path: string, from: 'files' | 'composer'): Promise<void> => {
  if (from === 'files') {
    await openFiles(page)
    await page.getByTestId('add-local-folder').click()
  } else {
    await openComposer(page)
    await page.getByTestId('your-files-grant-folder').click()
  }
  const crumb = page.getByTestId('grant-access-crumb-current')
  await expect(
    page.getByText("Your home folder itself can't be granted", { exact: false })
  ).toBeVisible({ timeout: 60_000 })
  await crumb.click()
  const input = page.getByRole('textbox', { name: 'Folder path' })
  await input.fill(path)
  await input.press('Enter')
  await expect(crumb).toHaveText(basename(path))
  await expect(page.getByTestId('grant-access-grant')).toBeEnabled()
}

const submit = async (page: Page): Promise<void> => {
  await page.getByTestId('grant-access-grant').click()
  await expect(page.getByTestId('grant-folder-access-dialog')).toBeHidden()
}

// The Files menu is on the right of the window and its submenu opens to the left. Move
// through the row towards the actual submenu before moving down to the desired action.
const manageFiles = async (page: Page, id: string, path: string): Promise<void> => {
  const row = page.getByTestId(`granted-root-${id}`)
  await row.getByLabel(`Manage access for ${basename(path)}`).click()
  const menu = page
    .getByRole('menu')
    .filter({ has: page.getByTestId(`granted-root-remove-${id}`) })
    .last()
  await expect(menu).toBeVisible()
  const origin = await row.boundingBox()
  const destination = await menu.boundingBox()
  if (!origin || !destination) throw new Error('Missing folder permission menu.')
  await page.mouse.move(destination.x + destination.width / 2, origin.y + origin.height / 2, {
    steps: 14
  })
}

const dismissMenus = async (page: Page): Promise<void> => {
  for (let depth = 0; depth < 4 && (await page.getByRole('menu').count()); depth++) {
    await page.keyboard.press('Escape')
  }
  await expect(page.getByRole('menu')).toHaveCount(0)
}

test('keeps a live Notebook running after revocation in Windows standard mode', async ({
  app
}, info) => {
  test.skip(mode !== 'standard')
  const python = await realpath(
    execFileSync(
      process.env.OPEN_SCIENCE_TEST_PYTHON ?? 'python',
      ['-I', '-c', 'import sys; print(sys.executable)'],
      { encoding: 'utf8', windowsHide: true }
    ).trim()
  )
  await app.completeOnboarding()
  const page = await app.configureFakeAgent()
  const wsl = await page.evaluate(() => window.api.settings.getWsl2BashPreviewStatus())
  const protection = await page.evaluate(() => window.api.settings.getNotebookNetworkStatus())
  await writeFile(info.outputPath('runtime-status.json'), JSON.stringify({ wsl, protection }))
  const runtimeId = await page.evaluate(async (path) => {
    await window.api.runtime.registerInterpreter('python', path)
    const runtime = (await window.api.runtime.listEnvironments()).python.find(
      (entry) => entry.interpreterPath === path || entry.envId === path
    )
    if (!runtime) throw new Error('Missing Python runtime')
    await window.api.runtime.setEnvironmentEnabled('python', runtime.envId, true)
    await window.api.settings.setDefaultPermissionProfile({ profile: 'auto' })
    return runtime.envId
  }, python)
  await createProject(page, 'Live folder permissions')
  const path = await app.createTestDirectory('shared-folder')
  const csv = join(path, '结果.csv')
  await choose(page, path, 'files')
  await page.getByRole('radio', { name: 'Read & write' }).click()
  await submit(page)
  const [root] = await roots(page)
  expect(root).toMatchObject({ path, access: 'rw' })
  const bind = async (): Promise<void> =>
    sendPrompt(
      page,
      `Prepare Notebook.\n${kernelRecoveryRequest}${JSON.stringify({ runtimeId })}`,
      'Windows Notebook prepared.',
      90_000
    )
  const cell = async (stage: string, code: string): Promise<void> =>
    sendPrompt(
      page,
      `Check file.\n${kernelRecoveryRequest}${JSON.stringify({ stage, code })}`,
      `Windows Notebook ${stage}:`,
      90_000
    )
  await bind()
  await cell(
    'before',
    `from pathlib import Path\nimport os\np = Path(${JSON.stringify(csv)})\nvalue = 41\np.write_text(str(os.getpid()))\nprint(value)`
  )
  const pid = await readFile(csv, 'utf8')
  expect(pid).toMatch(/^\d+$/u)
  await openFiles(page)
  await manageFiles(page, root.id, path)
  await page.getByTestId(`granted-root-remove-${root.id}`).click()
  await expect(page.getByTestId(`granted-root-${root.id}`)).toHaveCount(0)
  expect(await roots(page)).toEqual([])
  await expect(
    page.getByText('In standard mode, your system account may still allow reading and writing.')
  ).toBeVisible()
  await dismissMenus(page)
  await cell(
    'after',
    `assert p.read_text() == str(os.getpid())\nvalue += 1\np.write_text(f'{os.getpid()}:{value}')\nprint(value)`
  )
  expect(await readFile(csv, 'utf8')).toBe(`${pid}:42`)
  await page.getByRole('button', { name: 'New', exact: true }).click()
  await bind()
  await cell(
    'fresh',
    `from pathlib import Path\nimport os\np = Path(${JSON.stringify(csv)})\nassert p.read_text().endswith(':42')\np.write_text(str(os.getpid()))\nprint(os.getpid())`
  )
  const freshPid = await readFile(csv, 'utf8')
  expect(freshPid).toMatch(/^\d+$/u)
  expect(freshPid).not.toBe(pid)
  await writeFile(info.outputPath('notebook.json'), JSON.stringify({ pid, freshPid, value: 42 }))
})

for (const inject of [false, true]) {
  test(`revokes the first read-only grant ${inject ? 'with two injected unresolved receipts' : 'and synchronizes the composer across restart'}`, async ({
    app
  }, info) => {
    await app.completeOnboarding()
    let page = await app.configureFakeAgent()
    const brand = await app.captureBrandState()
    if (process.env.OPEN_SCIENCE_E2E_EXECUTABLE) expect(brand.packaged).toBe(true)
    const pending = []
    if (inject) {
      const storageRoot = await app.isolatedDataRoot()
      await app.close()
      const owner = new KernelProcessLifecycleOwner({ storageRoot })
      for (const processKey of ['python:default-python', 'repl']) {
        const child = spawn(process.execPath, ['-e', 'process.exit(0)'], {
          stdio: 'ignore',
          windowsHide: true
        })
        await once(child, 'exit')
        const token = owner.createOwnerToken()
        const path = join(storageRoot, `.open-science-process-tree-terminated-${token}.proof`)
        const proof = { path, requestPath: `${path}.request`, token }
        await writeFile(
          path,
          JSON.stringify({ version: 1, token, processState: 'termination-unknown' })
        )
        const intent = owner.beginSpawn(
          {
            laneKey: notebookLaneKey(
              createRootNotebookLane('test-project', 'test-session', 'test-frame')
            ),
            kernelEpochId: `legacy-${token}`,
            processKey
          },
          undefined,
          proof
        )
        pending.push({ receipt: owner.recordSpawned(intent, { pid: child.pid! }), proof })
      }
      page = await app.restart()
      for (const { proof } of pending) {
        await expect
          .poll(() => readFile(proof.requestPath, 'utf8').catch(() => ''))
          .toBe(proof.token)
      }
    }
    await createProject(page, 'Folder access')
    const path = join(
      await app.createTestDirectory('outside'),
      '通路包-中文目录-一百条信号学习资料-平铺版'
    )
    await mkdir(path)
    const result = join(path, '结果.csv')
    await writeFile(result, 'original')
    expect(await roots(page)).toEqual([])
    await choose(page, path, 'files')
    await expect(page.getByTestId('grant-access-grant')).toHaveText('Grant read-only access')
    await submit(page)
    const granted = await roots(page)
    expect(granted).toMatchObject([{ path, access: 'ro' }])
    const { id } = granted[0]
    await openFiles(page)
    const row = page.getByTestId(`granted-root-${id}`)
    await expect(row).toContainText('Read-only')
    await manageFiles(page, id, path)
    const remove = page.getByTestId(`granted-root-remove-${id}`)
    await expect(remove).toBeVisible()
    const start = performance.now()
    await remove.click()
    await expect(row).toHaveCount(0)
    expect(await roots(page)).toEqual([])
    const elapsedMs = Math.round(performance.now() - start)
    const evidence = { packaged: brand.packaged, id, elapsedMs, injectedReceipts: pending.length }
    await writeFile(info.outputPath('first-revocation.json'), JSON.stringify(evidence))
    for (const { receipt, proof } of pending) {
      expect(JSON.parse(await readFile(receipt.path, 'utf8')).receiptId).toBe(receipt.receiptId)
      await writeFile(
        proof.path,
        JSON.stringify({ version: 1, token: proof.token, processState: 'started-and-reaped' })
      )
    }
    expect(elapsedMs).toBeLessThan(10_000)
    await expect(page.getByTestId('add-local-folder')).toBeVisible()
    await page.screenshot({ path: info.outputPath('revoked.png') })
    await dismissMenus(page)
    await openComposer(page)
    await expect(page.getByText('No folders granted yet.')).toBeVisible()
    await dismissMenus(page)
    expect(await readFile(result, 'utf8')).toBe('original')
    page = await app.restart()
    expect(await roots(page)).toEqual([])
    if (inject) return
    await createProject(page, 'Regrant')
    await choose(page, path, 'composer')
    await page.getByRole('radio', { name: 'Read & write' }).click()
    await submit(page)
    await dismissMenus(page)
    const regranted = await roots(page)
    expect(regranted).toMatchObject([{ path, access: 'rw' }])
    const newId = regranted[0].id
    expect(newId).not.toBe(id)
    await choose(page, path, 'files')
    await expect(page.getByTestId('grant-access-grant')).toHaveText('Use this folder')
    await page.getByTestId('grant-access-cancel').click()
    expect(await roots(page)).toEqual(regranted)
    await openComposer(page)
    await page.getByTestId(`your-files-manage-${newId}`).hover()
    await page.getByLabel('Help for Revoke access').hover()
    const help = page
      .getByRole('tooltip')
      .filter({ hasText: 'Removes this grant from all sessions.' })
    await expect(help).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(help).toBeHidden()
    await expect(page.getByTestId(`granted-root-remove-${newId}`)).toBeVisible()
    expect(await roots(page)).toEqual(regranted)
    await page.getByTestId(`granted-root-make-read-only-${newId}`).click()
    await expect(page.getByTestId(`your-files-root-${newId}`)).toContainText('Read-only')
    expect(await roots(page)).toMatchObject([{ id: newId, access: 'ro' }])
    await dismissMenus(page)
    await openFiles(page)
    await manageFiles(page, newId, path)
    await page.getByTestId(`granted-root-allow-writes-${newId}`).click()
    await expect(page.getByTestId(`granted-root-${newId}`)).toContainText('Read & write')
    expect(await roots(page)).toMatchObject([{ id: newId, access: 'rw' }])
  })
}
