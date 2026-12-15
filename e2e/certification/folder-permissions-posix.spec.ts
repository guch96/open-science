import { expect } from '@playwright/test'
import { realpath, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from '../fixtures/electron-app'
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

for (const reuse of [true, false]) {
  test(`applies revocation to queued work with a ${reuse ? 'retained' : 'fresh'} Python kernel`, async ({
    app
  }, info) => {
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
    await createProject(page, 'Queued folder permissions')
    const folder = await realpath(await app.createTestDirectory('dataset'))
    const csv = join(folder, '结果.csv')
    const release = join(await app.createTestDirectory('queue'), 'release')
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
