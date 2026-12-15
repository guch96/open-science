import { expect, type Page } from '@playwright/test'
import { realpath, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type ElectronApp } from '../fixtures/electron-app'
import { submitPromptViaUi } from '../fixtures/conversation'
import { kernelRecoveryRequest } from '../fixtures/kernel-fence.mjs'
import {
  choose,
  dismissMenus,
  manageFiles,
  openFiles,
  roots,
  submit
} from './folder-access-helpers'
import { createProject, sendPrompt } from './helpers'

const interpreter = process.env.OPEN_SCIENCE_TEST_PYTHON
test.skip(
  !['darwin', 'linux'].includes(process.platform) ||
    process.env.OPEN_SCIENCE_E2E_FOLDER_PERMISSIONS !== 'restricted' ||
    !interpreter,
  'Opt in with restricted folder permissions and a Python interpreter.'
)
test.setTimeout(300_000)

async function prepare(app: ElectronApp): Promise<{
  page: Page
  projectId: string
  runtimeId: string
  folder: string
  csv: string
  id: string
  grant: () => Promise<string>
  idle: () => Promise<void>
  bind: () => Promise<void>
}> {
  await app.completeOnboarding()
  const page = await app.configureFakeAgent()
  const runtimeId = await page.evaluate(
    async (path) => {
      await window.api.runtime.registerInterpreter('python', path)
      const runtime = (await window.api.runtime.listEnvironments()).python.find(
        (entry) => entry.interpreterPath === path || entry.envId === path
      )
      if (!runtime) throw new Error('Missing registered Python interpreter')
      await window.api.runtime.setEnvironmentEnabled('python', runtime.envId, true)
      await window.api.settings.setDefaultPermissionProfile({ profile: 'auto' })
      return runtime.envId
    },
    await realpath(interpreter!)
  )
  const projectId = await createProject(page, 'Folder permissions')
  const folder = await realpath(await app.createTestDirectory('dataset'))
  const csv = join(folder, '结果.csv')

  await writeFile(csv, 'seed')
  const grant = async (): Promise<string> => {
    await choose(page, folder, 'files')
    await page.getByRole('radio', { name: 'Read & write' }).click()
    await submit(page)
    await dismissMenus(page)
    const grants = await roots(page)
    expect(grants).toMatchObject([{ path: folder, access: 'rw' }])
    return grants[0].id
  }
  const id = await grant()
  const idle = async (): Promise<void> => {
    await expect(page.getByRole('button', { name: 'Send message', exact: true })).toBeVisible({
      timeout: 60_000
    })
  }
  const bind = async (): Promise<void> => {
    await sendPrompt(
      page,
      `Prepare.\n${kernelRecoveryRequest}${JSON.stringify({ runtimeId })}`,
      'Windows Notebook prepared.',
      60_000
    )
    await idle()
  }
  return { page, projectId, runtimeId, folder, csv, id, grant, idle, bind }
}

test('applies a read-only grant to new and individually restarted Notebooks', async ({
  app
}, info) => {
  const { page, projectId, folder, csv, id, bind, idle } = await prepare(app)
  const cell = async (stage: string, code: string): Promise<void> => {
    await sendPrompt(
      page,
      `Check.\n${kernelRecoveryRequest}${JSON.stringify({ stage, code })}`,
      `Windows Notebook ${stage}:`,
      60000
    )
    await idle()
  }
  const session = page.getByTestId('workspace-file-drop-zone')
  // Linux PID namespaces can reuse the same PID. Include starttime (proc stat field 22).
  const init = `from pathlib import Path
import os, sys
def process_identity():
    if sys.platform == 'linux':
        return os.getpid(), Path('/proc/self/stat').read_text().rsplit(')', 1)[1].split()[19]
    return os.getpid()
p = Path(${JSON.stringify(csv)})`
  await bind()
  await cell(
    'original',
    `${init}
identity = process_identity()
value = 41
handle = p.open('a')
print(identity)`
  )
  const original = (await session.getAttribute('data-session-id'))!
  await openFiles(page)
  await manageFiles(page, id, folder)
  const notice = 'Existing Notebooks may still create, modify or delete files.'
  await page.getByLabel('Help for Read-only').press('Enter')
  await expect(page.getByRole('tooltip').filter({ hasText: notice })).toBeVisible()
  await dismissMenus(page)
  expect(await roots(page)).toMatchObject([{ id, access: 'rw' }])
  await openFiles(page)
  await manageFiles(page, id, folder)
  await page.getByTestId(`granted-root-make-read-only-${id}`).click()
  await expect(page.getByRole('status').filter({ hasText: notice })).toBeVisible()
  expect(await roots(page)).toMatchObject([{ id, access: 'ro' }])
  await page.screenshot({ path: info.outputPath('retained-writer.png') })
  await dismissMenus(page)
  await cell(
    'retained',
    `assert identity == process_identity() and value + 1 == 42
handle.write('-open')
handle.close()
with p.open('a') as f: f.write('-reopened')
print(value+1)`
  )
  expect(await readFile(csv, 'utf8')).toBe('seed-open-reopened')
  const check = `${init}
assert 'value' not in globals()
assert p.read_text() == 'seed-open-reopened'
for target in [p, p.with_name('new.csv')]:
    try: target.open('a').close()
    except OSError as e: assert e.errno in (1, 13, 30), e
    else: raise AssertionError('Unexpected write access')
print(process_identity())`
  await page.getByRole('button', { name: 'New', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'New conversation' })).toBeVisible()
  await bind()
  await cell('fresh', check)
  await page.locator(`[data-session-id="${original}"] [data-slot="session-open-button"]`).click()
  await expect(session).toHaveAttribute('data-session-id', original)
  if (!(await page.getByTestId('notebook-cells').filter({ visible: true }).count()))
    await page.getByRole('button', { name: 'Open notebook', exact: true }).click()
  const differences = page.getByTestId('notebook-folder-differences').filter({ visible: true })
  await differences.getByText('View differences').click()
  await differences.getByRole('button', { name: 'Restart this Notebook…' }).click()
  await page.getByRole('button', { name: 'Restart this Notebook', exact: true }).click()
  await expect(differences).toBeHidden({ timeout: 30000 })
  await cell('restarted', check)
  const history = await app.readNotebookFixtureRuns(projectId, original)
  const output = (stage: string): string =>
    history.find((run) => run.cellId === stage)!.text.stdout.trim()
  expect(output('retained')).toBe('42')
  expect(output('restarted')).not.toBe(output('original'))
  expect(await readFile(csv, 'utf8')).toBe('seed-open-reopened')
  await openFiles(page)
  await expect(page.getByTestId(`granted-root-${id}`)).toBeVisible()
  await expect(page.getByText(notice, { exact: false })).toHaveCount(0)
})

for (const reuse of [true, false]) {
  test(`applies revocation to queued work with a ${reuse ? 'retained' : 'fresh'} Python kernel`, async ({
    app
  }, info) => {
    const { page, runtimeId, folder, csv, id, grant, idle, bind } = await prepare(app)
    const release = join(await app.createTestDirectory('queue'), 'release')
    await bind()
    const init = `from pathlib import Path\nimport os\np = Path(${JSON.stringify(csv)})`
    // A gated bind keeps the conversation busy without starting the fresh interpreter.
    const queued = reuse
      ? `assert identity==os.getpid() and value+1==42\nprint(42)`
      : `${init}
for mode in ['r','a']:
    try: p.open(mode).close()
    except OSError as err: assert err.errno in (1,2,13), err
    else: raise AssertionError('Revoked path still accessible')
print('denied')`
    if (reuse) {
      const first = {
        stage: 'before',
        code: `${init}\nassert p.read_text() == 'seed'\nidentity = os.getpid()\nvalue = 41`
      }
      await sendPrompt(
        page,
        `Warm up.\n${kernelRecoveryRequest}${JSON.stringify(first)}`,
        'Windows Notebook before:',
        60_000
      )
      await idle()
    }
    await submitPromptViaUi(
      page,
      `Release Notebook call: ${JSON.stringify(release)}\n${kernelRecoveryRequest}${JSON.stringify({ runtimeId })}`
    )
    await expect(page.getByRole('button', { name: 'Cancel run', exact: true })).toBeVisible()
    await page
      .getByRole('textbox', { name: 'Ask anything' })
      .fill(`Queued.\n${kernelRecoveryRequest}${JSON.stringify({ stage: 'queued', code: queued })}`)
    await page.getByTestId('composer-queue-submit').click()
    await expect(page.getByTestId('composer-queue-trigger')).toBeVisible()
    await openFiles(page)
    await manageFiles(page, id, folder)
    await page.getByTestId(`granted-root-remove-${id}`).click()
    await expect(page.getByTestId(`granted-root-${id}`)).toHaveCount(0)
    await dismissMenus(page)
    expect(await roots(page)).toEqual([])
    await page.screenshot({ path: info.outputPath('revoked-while-queued.png') })
    await writeFile(release, 'go')
    await expect(page.getByText('Windows Notebook queued:')).toBeVisible({ timeout: 90_000 })
    await idle()
    expect(await readFile(csv, 'utf8')).toBe('seed')
    const replacement = await grant()
    expect(replacement).not.toBe(id)
    await page.getByRole('button', { name: 'New', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'New conversation' })).toBeVisible()
    await bind()
    const code = `${init}\np.write_text(p.read_text()+'-saved')`
    await sendPrompt(
      page,
      `Write.\n${kernelRecoveryRequest}${JSON.stringify({ stage: 'replacement', code })}`,
      'Windows Notebook replacement:',
      60_000
    )
    expect(await readFile(csv, 'utf8')).toBe('seed-saved')
    expect(await roots(await app.restart())).toMatchObject([{ id: replacement, access: 'rw' }])
  })
}
