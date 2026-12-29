import { expect, test } from 'claude-code/testing'
import type { Engine, TestBody } from 'claude-code/testing'

type On = Parameters<TestBody>[1]

const slash = (p: string) => p.replace(/\\/g, '/')
// Stands in for the small copy: a plain 405x720 PNG (the engine checks that a PNG is whole)
const THUMB = 'iVBORw0KGgoAAAANSUhEUgAAAZUAAALQAQAAAABwXdDUAAAAO0lEQVR42u3BgQAAAADDoPlT3+AEVQEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAPAMkkAAAfPYU+kAAAAASUVORK5CYII='
// Stands in for the large copy: a plain 1440x2560 PNG
const BIG = 'iVBORw0KGgoAAAANSUhEUgAABaAAAAoAAQAAAABvj7hiAAAB10lEQVR42u3BAQEAAACCIP+vbkhAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACvBhJpAAE7xhimAAAAAElFTkSuQmCC'

type Options = {
  cell?: { width: number; height: number } // one cell in pixels, as the terminal reports it
  size?: [number, number] // width and height sips reports for the original
  said?: string[] // the replies of this conversation
  failsBig?: boolean // making the large copy fails
  partBytes?: number[] // sizes of the copies sips makes, in turn
  links?: Record<string, string> // a path's ending, and the real path it leads to
  hasSips?: boolean
  python?: { where: string; exitCode: number; stdout: string } // what where.exe finds, and how prepare.py ends
}

// env: environment variables. files: the image files that exist, by the end of their path.
// Returns the commands that ran, as argument lists; a command that makes a copy makes that file exist. On it also:
// envs (their environment), commands (registered slash commands), kept (state kept with the transcript), panes (opened and closed)
function fakeHost(
  on: On, env: Record<string, string>, files: string[],
  { cell, size = [1440, 480], said = [], failsBig = false, partBytes = [], links = {}, hasSips = true, python }: Options = {},
) {
  const runs: string[][] & { envs: (Record<string, string> | undefined)[]; commands: string[]; kept: string[]; panes: unknown[] } =
    Object.assign([], { envs: [], commands: [], kept: [], panes: [] })
  const made = new Map<string, string>() // name of a copy (the engine may respell the folder) and its content
  const name = (p: string) => slash(p).split('/').pop() ?? ''
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('env.get', (_$, e) => ({ value: env[e.name] }))
  const isFile = (p: string) => {
    if (slash(p).startsWith('//')) throw new Error('refused: a network location is not reached from here') // as the engine does
    return files.some(f => slash(p).endsWith(f))
  }
  on('fs.stat', (_$, e) => {
    if (!isFile(e.path) && !made.has(name(e.path))) throw new Error('ENOENT')
    const link = Object.keys(links).find(l => slash(e.path).endsWith(l))
    const realPath = link ? links[link] : e.path
    return { value: { kind: 'file', size: isFile(e.path) ? 100 : partBytes.shift() ?? 100, mtimeMs: 5000.7, isLink: !!link, realPath } }
  })
  on('fs.exists', (_$, e) => ({ value: slash(e.path).endsWith('/usr/bin/sips') ? hasSips : isFile(e.path) || made.has(name(e.path)) }))
  on('fs.read', (_$, e) => {
    const base64 = made.get(name(e.path))
    if (!base64) throw new Error('ENOENT')
    return { value: { base64 } }
  })
  on('process.run', (_$, e) => {
    runs.push([...e.argv])
    runs.envs.push(e.init?.env)
    if (python && /where\.exe$|python\.exe$/.test(e.argv[0] ?? '')) {
      const isWhere = /where\.exe$/.test(e.argv[0] ?? '')
      return { value: { exitCode: isWhere ? 0 : python.exitCode, stdout: isWhere ? python.where : python.stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
    }
    const isSizeQuery = e.argv.includes('-g') // sips only tells the size: no copy
    const out = isSizeQuery ? undefined : e.init?.env?.PIC_OUT ?? (/sips|mv/.test(e.argv[0] ?? '') ? e.argv.at(-1) : undefined)
    const isBig = e.argv.join(' ').includes('2560')
    if (out && !(isBig && failsBig)) made.set(name(out), isBig ? BIG : THUMB)
    const stdout = isSizeQuery ? `${e.argv.at(-1)}\n  pixelWidth: ${size[0]}\n  pixelHeight: ${size[1]}\n` : ''
    return { value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  // Answers only the engine's cellPixels. The mod's own state stays in the test's store, so that a write redraws
  on('state.get', (_$, e, next) => {
    const key: string = e.key
    return key === 'cellPixels' ? { value: { value: cell, version: 1 } } : next(e)
  })
  on('state.set', (_$, e, next) => {
    if (e.lasts === 'transcript') runs.kept.push(e.key)
    return next(e)
  })
  on('command.register', (_$, e) => {
    runs.commands.push(e.name)
    return { value: { command: e.name } }
  })
  on('session.messages', () => ({ value: said.map(text => ({ role: 'assistant' as const, text, toolUses: [] })) }))
  on('ui.open', (_$, e) => {
    runs.panes.push(e)
    return { value: { isPlaced: true } }
  })
  on('ui.close', (_$, e) => {
    runs.panes.push(`closed ${e.id}`)
    return { value: undefined }
  })
  on('prompt.compose', () => ({ sections: [{ id: 'intro', text: 'The original prompt', scope: 'shared' }] }))
  // Stands in for the message row the engine draws
  on('ui.render', (_$, e) => ({ type: 'Text', children: [`● ${String((e.props as { text: string }).text)}`] }))
  return runs
}

// The person types /pic [args]
const pic = ($: Engine, args = '') =>
  $.command.run({ command: 'pic', args, origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 80 } })

const mount = ($: Engine, text: string, requestId = 'm1', viewport?: { columns: number; rows: number; isFullscreen: boolean }) =>
  $.ui.mount({
    plugin: 'answer-image', surface: 'terminal', component: 'AssistantMessage', requestId, viewport,
    props: { text, isFirstOfReply: true },
  })

// The pane. By default full, 170x42 cells inside
const mountPane = ($: Engine, bodyColumns = 170, bodyRows = 42, placement: 'full' | 'dock' | 'inline' = 'full') =>
  $.ui.mount({
    plugin: 'answer-image', surface: 'terminal', component: 'Pane', requestId: 'picture',
    props: { title: '', isFocused: true, bodyColumns, placement, scroll: { offset: 0, bodyRows }, view: {} },
  })

const WINDOWS = { TERM_PROGRAM: 'ghostty', OS: 'Windows_NT', TEMP: 'C:\\T', SystemRoot: 'C:\\Windows' }
const MAC = { KITTY_WINDOW_ID: '1' }
const CELL = { width: 10, height: 22 }

test('Windows: draws a reduced copy in proportion, and makes it once per picture', async ($, on) => {
  const runs = fakeHost(on, WINDOWS, ['/out/shot.png'], { cell: CELL })
  const text = 'Done.\n\n![the shot](D:/proj/out/shot.png)\n\nBye.'
  const ui = await mount($, text)

  expect(await ui.find({ type: 'Text', text: `● ${text}` })).toBeDefined()
  const image = await ui.find({ type: 'Image', key: 'pic-0' })
  expect(image?.props.source).toEqual({ png: THUMB })
  // A 405x720 copy in 10x22 cells: 20 rows, round(2.2 * 20 * 405 / 720) = 25 columns
  expect([image?.props.columns, image?.props.rows, image?.props.alt]).toEqual([25, 20, 'the shot'])

  expect(runs.length).toBe(1)
  expect(runs[0]?.slice(0, 4)).toEqual(['C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', '-NoProfile', '-NonInteractive', '-Command'])
  expect(runs.envs[0]?.PIC_IN).toBe('D:/proj/out/shot.png')
  expect(runs.envs[0]?.PIC_OUT).toMatch(/^C:\/T\/claude-answer-image\/[0-9a-f]{8}\.png$/)
  expect(runs[0]?.[4]).not.toContain('"') // a double quote breaks the way Windows passes arguments

  const again = await mount($, 'Again ![the shot](D:/proj/out/shot.png)', 'm2')
  expect(await again.find({ type: 'Image', key: 'pic-0' })).toBeDefined()
  expect(runs.length).toBe(1)
})

test('macOS: reads a relative path from the session folder, reduces with sips, and takes cells as 1:2 when unknown', async ($, on) => {
  const runs = fakeHost(on, { ...MAC, TMPDIR: '/var/t/' }, ['/work/out/a.jpg'])
  await $.session.start({ cwd: '/work', surface: 'terminal', isInteractive: true })
  const ui = await mount($, '![](out/a.jpg)')

  const image = await ui.find({ type: 'Image', key: 'pic-0' })
  expect(image?.props.source).toEqual({ png: THUMB })
  // 20 rows, round(2 * 20 * 405 / 720) = 23 columns
  expect([image?.props.columns, image?.props.rows, image?.props.alt]).toEqual([23, 20, 'image'])
  expect(runs[0]).toEqual(['/bin/mkdir', '-p', '/var/t/claude-answer-image'])
  expect(runs[1]).toEqual(['/usr/bin/sips', '-g', 'pixelWidth', '-g', 'pixelHeight', '/work/out/a.jpg'])
  expect(runs[2]?.slice(0, 8)).toEqual(['/usr/bin/sips', '-s', 'format', 'png', '-Z', '720', '/work/out/a.jpg', '--out'])
})

test('macOS: does not enlarge a small picture', async ($, on) => {
  const runs = fakeHost(on, MAC, ['/work/icon.png'], { size: [100, 50] })
  const ui = await mount($, '![icon](/work/icon.png)')
  expect(await ui.find({ type: 'Image', key: 'pic-0' })).toBeDefined()
  expect(runs[2]?.slice(0, 6)).toEqual(['/usr/bin/sips', '-s', 'format', 'png', '/work/icon.png', '--out'])
})

test('macOS: leaves a picture of more than 100 megapixels alone', async ($, on) => {
  const runs = fakeHost(on, MAC, ['/work/bomb.png'], { size: [50000, 50000] })
  const ui = await mount($, '![bomb](/work/bomb.png)')
  expect(await ui.find({ type: 'Image' })).toBeUndefined()
  expect(runs.some(r => r.includes('format'))).toBe(false)
})

test('takes paths with parentheses, spaces and other scripts, plain or in angle brackets', async ($, on) => {
  const runs = fakeHost(on, WINDOWS, ['/été (1)/写真 a.png', "/it's (2)/b.JPG"])
  const ui = await mount($, "![one](D:/été (1)/写真 a.png)\n![two](<D:/it's (2)/b.JPG>)")
  expect((await ui.findAll({ type: 'Image' })).length).toBe(2)
  expect(runs.envs.map(e => e?.PIC_IN)).toEqual(['D:/été (1)/写真 a.png', "D:/it's (2)/b.JPG"])
})

test('a file name never becomes part of the PowerShell script', async ($, on) => {
  const runs = fakeHost(on, WINDOWS, ['/p/a’;calc;’.png']) // PowerShell also ends a string at a curly quote
  const evil = 'D:/p/a’;calc;’.png'
  const ui = await mount($, `![x](${evil})`)
  expect(await ui.find({ type: 'Image' })).toBeDefined()
  expect(runs[0]?.join(' ')).not.toContain('calc')
  expect(runs.envs[0]?.PIC_IN).toBe(evil)
})

test('a link counts as the file it leads to', async ($, on) => {
  const runs = fakeHost(on, MAC, ['/p/run.png', '/p/ok.png'], { links: { '/p/run.png': '/p/run.command', '/p/ok.png': '/q/real.jpg' } })
  const ui = await mount($, '![no](/p/run.png) ![yes](/p/ok.png)')
  expect((await ui.findAll({ type: 'Image' })).map(i => i.props.alt)).toEqual(['yes'])
  expect(runs.some(r => r.includes('/p/run.png'))).toBe(false)
})

const FACTS = { model: 'm', promptModel: 'm', tools: [], outputStyle: null, traits: [] } as const
const sectionsOf = async ($: Engine) => (await $.prompt.compose({ ...FACTS, surfaces: ['terminal'] })).sections

test('tells Claude how to show a picture, in a terminal that can draw one', async ($, on) => {
  fakeHost(on, { TERM_PROGRAM: 'ghostty' }, [])
  const sections = await sectionsOf($)
  expect(sections.map(s => [s.id, s.scope])).toEqual([['intro', 'shared'], ['answer-image:pictures', 'session']])
  expect(sections[1]?.text).toContain('![short description](absolute path of the file)')
})

test('tells Claude nothing in a session without a screen (claude -p)', async ($, on) => {
  fakeHost(on, { TERM_PROGRAM: 'ghostty' }, [])
  expect((await $.prompt.compose({ ...FACTS, surfaces: [], traits: ['print'] })).sections.map(s => s.id)).toEqual(['intro'])
})

for (const [name, env, open] of [
  ['Windows Terminal', { OS: 'Windows_NT', SystemRoot: 'C:\\Windows' }, 'Invoke-Item -LiteralPath $env:PIC_IN'],
  ['Apple Terminal', { TERM_PROGRAM: 'Apple_Terminal' }, 'D:/p/a.png'],
] as const) {
  test(`${name}, which cannot draw pictures, gets a button that opens the file, and Claude knows`, async ($, on) => {
    const host = fakeHost(on, env, ['/p/a.png'])
    await $.session.start({ cwd: '/work', surface: 'terminal', isInteractive: true })
    expect(host.commands).toEqual(['pic'])
    expect((await sectionsOf($))[1]?.text).toContain('cannot draw pictures')
    const ui = await mount($, '![one](D:/p/a.png) ![gone](D:/p/gone.png)')
    expect(await ui.find({ type: 'Image' })).toBeUndefined()
    expect((await ui.findAll({ type: 'Button' })).map(b => b.text)).toEqual(['▣ Open one'])
    expect(host.length).toBe(0) // nothing runs until the click
    await ui.press({ key: 'open-0' })
    expect(host.length).toBe(1)
    expect(host[0]?.at(-1)).toBe(open)

    expect((await pic($, 'off')).text).toContain('are off')
    expect(await ui.find({ type: 'Button' })).toBeUndefined()
    expect((await pic($, 'on')).context?.[0]).toContain('cannot draw pictures')
  })
}

const HERDR = { OS: 'Windows_NT', SystemRoot: 'C:\\Windows', TERM_PROGRAM: 'herdr' }
const PYTHON = { where: 'C:\\Py\\python.exe\r\nD:\\Other\\python.exe\r\n', exitCode: 0, stdout: '[[["\\ue000\\ue021\\ue021", "#112233"], ["\\ue021", "#445566"]], [["\\ue001\\ue021\\ue021\\ue021", "#778899"]]]' }

// The colored runs under a laid picture: [color, text]
const runsOf = async (ui: Awaited<ReturnType<typeof mount>>) =>
  (await ui.findAll({ type: 'Text' })).filter(t => t.props.backgroundColor).map(t => [t.props.color, t.props.backgroundColor, t.text])

test('herdr on Windows: draws the rows to lay a picture over, as prepare.py gives them, and keeps the button', async ($, on) => {
  const host = fakeHost(on, HERDR, ['/p/a.png'], { python: PYTHON })
  const ui = await mount($, '![one](D:/p/a.png) ![gone](D:/p/gone.png)')
  expect(await runsOf(ui)).toEqual([
    ['#112233', '#112233', '\ue000\ue021\ue021'], ['#445566', '#445566', '\ue021'], ['#778899', '#778899', '\ue001\ue021\ue021\ue021'],
  ])
  expect((await ui.findAll({ type: 'Button' })).map(b => b.text)).toEqual(['▣ Open one'])

  // Python is started by its full path, and the picture is an argument of its own
  expect(host[0]).toEqual(['C:\\Windows\\System32\\where.exe', '$PATH:python.exe'])
  expect(host[1]?.[0]).toBe('C:\\Py\\python.exe')
  expect(slash(host[1]?.[1] ?? '')).toMatch(/\/scripts\/prepare\.py$/)
  expect(host[1]?.slice(2)).toEqual(['D:/p/a.png', '70', '30']) // 80 columns less the margins, down to a step of ten
  await mount($, 'Again ![one](D:/p/a.png)', 'm2')
  expect(host.length).toBe(2) // made once

  await pic($, 'off')
  expect(await runsOf(ui)).toEqual([])
})

for (const [name, python] of [
  ['no Python', { where: '', exitCode: 0, stdout: '' }],
  ['a Python without numpy or Pillow, or another terminal than Windows Terminal', { ...PYTHON, exitCode: 1, stdout: '' }],
] as const) {
  test(`herdr on Windows with ${name}: the button alone`, async ($, on) => {
    fakeHost(on, HERDR, ['/p/a.png'], { python })
    const ui = await mount($, '![one](D:/p/a.png)')
    expect(await runsOf(ui)).toEqual([])
    expect((await ui.findAll({ type: 'Button' })).map(b => b.text)).toEqual(['▣ Open one'])
  })
}

test('outside the fullscreen layout, where clicks do not arrive, says how to get them', async ($, on) => {
  fakeHost(on, { TERM_PROGRAM: 'Apple_Terminal' }, ['/p/a.png'])
  const ui = await mount($, '![one](/p/a.png)', 'm1', { columns: 80, rows: 24, isFullscreen: false })
  expect(await ui.find({ type: 'Button' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: 'To open pictures with a click, type /tui fullscreen' })).toBeDefined()
})

for (const [where, env, hasSips] of [
  ['a terminal without Kitty graphics across ssh', { TERM_PROGRAM: 'Apple_Terminal', SSH_CONNECTION: '1' }, true],
  ['a system without an image tool (Linux)', { TERM_PROGRAM: 'ghostty' }, false],
] as const) {
  test(`does nothing in ${where}`, async ($, on) => {
    const host = fakeHost(on, env, ['/out/shot.png'], { hasSips })
    await $.session.start({ cwd: '/work', surface: 'terminal', isInteractive: true })
    expect(host.commands).toEqual([])
    expect((await sectionsOf($)).map(s => s.id)).toEqual(['intro'])
    const ui = await mount($, '![the shot](/proj/out/shot.png)')
    expect(await ui.find({ type: 'Image' })).toBeUndefined()
    expect(host.length).toBe(0)
  })
}

test('/pic turns the pictures of this conversation off and on, on screen and for Claude', async ($, on) => {
  const host = fakeHost(on, WINDOWS, ['/out/shot.png'])
  await $.session.start({ cwd: 'D:/proj', surface: 'terminal', isInteractive: true })
  expect(host.commands).toEqual(['pic'])
  const ui = await mount($, '![the shot](D:/proj/out/shot.png)')
  expect(await ui.find({ type: 'Image' })).toBeDefined()

  const off = await pic($)
  expect(off.text).toContain('are off')
  expect(off.isTextDisplayOnly).toBe(true)
  expect(off.context?.[0]).toContain('turned picture previews off')
  expect(host.kept).toEqual(['isOff']) // kept with the transcript, for a resumed conversation
  expect(await ui.find({ type: 'Image' })).toBeUndefined()
  expect((await sectionsOf($)).map(s => s.id)).toEqual(['intro'])

  expect((await pic($, 'off')).text).toContain('are off') // off stays off
  const again = await pic($)
  expect(again.text).toContain('are on')
  expect(again.context?.[0]).toContain('![short description](absolute path of the file)')
  expect(await ui.find({ type: 'Image' })).toBeDefined()
})

test('/pic with any other word changes nothing and tells the usage', async ($, on) => {
  const host = fakeHost(on, WINDOWS, ['/out/shot.png'])
  const ui = await mount($, '![the shot](D:/proj/out/shot.png)')
  const said = await pic($, 'on off is broken')
  expect(said.text).toContain('Reply pictures are on')
  expect(said.context).toBeUndefined()
  expect(host.kept).toEqual([])
  expect(await ui.find({ type: 'Image' })).toBeDefined()

  await pic($, ' OFF ') // spaces and capitals are fine
  expect((await pic($, 'please')).text).toContain('Reply pictures are off')
  expect(await ui.find({ type: 'Image' })).toBeUndefined()
})

test('leaves missing files and paths that are not images alone', async ($, on) => {
  const runs = fakeHost(on, WINDOWS, [])
  const ui = await mount($, '![gone](D:/proj/none.png) and [a page](D:/proj/a.md)')
  expect(await ui.find({ type: 'Image' })).toBeUndefined()
  expect(runs.length).toBe(0)
})

test('a click opens the pane, which steps through the pictures of the conversation in order', async ($, on) => {
  const said = ['![one](D:/p/a.png)', 'text ![share](\\\\nas\\p\\z.png)', '![two](D:/p/b.png) and ![gone](D:/p/gone.png)', 'again ![one](D:/p/a.png)\n![three](<D:/p/c (1).png>)']
  const host = fakeHost(on, WINDOWS, ['/p/a.png', '/p/b.png', '/p/c (1).png'], { cell: CELL, said })
  const reply = await mount($, said[2] ?? '')
  const pane = await mountPane($)
  expect(await pane.find({ type: 'Image' })).toBeUndefined() // nothing was clicked yet

  await reply.press({ key: 'zoom-0' })
  expect(host.panes).toMatchObject([{ id: 'picture', placement: 'full', closeOnEscape: true }])
  const big = await pane.find({ type: 'Image', key: 'big' })
  expect(big?.props.source).toEqual({ png: BIG })
  // A 1440x2560 copy in 41 rows (the bottom row is the buttons'): round(2.2 * 41 * 1440 / 2560) = 51 columns
  expect([big?.props.columns, big?.props.rows, big?.props.alt]).toEqual([51, 41, 'two'])
  // The missing file, the network path and the repeated picture do not count
  expect(await pane.find({ type: 'Text', text: '2/3 two · b.png' })).toBeDefined()

  await pane.press({ key: 'next' })
  expect(await pane.find({ type: 'Text', text: '3/3 three · c (1).png' })).toBeDefined()
  await pane.press({ key: 'next' })
  expect(await pane.find({ type: 'Text', text: '1/3 one · a.png' })).toBeDefined()
  await pane.press({ key: 'prev' })
  expect(await pane.find({ type: 'Text', text: '3/3 three · c (1).png' })).toBeDefined()

  await pane.press({ key: 'file' })
  expect(host.at(-1)?.at(-1)).toBe('Invoke-Item -LiteralPath $env:PIC_IN')
  expect(host.envs.at(-1)).toEqual({ PIC_IN: 'D:/p/c (1).png' })
  await pane.press({ key: 'shot' }) // a click on the large picture closes the pane
  expect(host.panes.slice(1)).toEqual(['closed picture'])
})

test('a single picture has no Previous and Next, and a narrow pane limits its width', async ($, on) => {
  fakeHost(on, WINDOWS, ['/p/a.png'], { cell: CELL })
  const reply = await mount($, '![one](D:/p/a.png)') // a picture that is not in the transcript opens too
  const pane = await mountPane($, 30)
  await reply.press({ key: 'zoom-0' })
  const big = await pane.find({ type: 'Image', key: 'big' })
  expect([big?.props.columns, big?.props.rows]).toEqual([29, 23]) // round(29 * 2560 / 1440 / 2.2) = 23 rows
  expect(await pane.find({ key: 'next' })).toBeUndefined()
  expect(await pane.find({ type: 'Text', text: 'one · a.png' })).toBeDefined()
})

test('a click on a picture whose file is gone says so, and opens nothing else', async ($, on) => {
  const files = ['/p/a.png', '/p/b.png']
  const host = fakeHost(on, WINDOWS, files, { said: ['![one](D:/p/a.png)', '![two](D:/p/b.png)'] })
  const reply = await mount($, '![two](D:/p/b.png)')
  const pane = await mountPane($)
  files.pop()
  await reply.press({ key: 'zoom-0' })
  expect(await pane.find({ type: 'Text', text: 'This picture cannot be opened' })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: '2/2 two · b.png' })).toBeDefined()
  host.length = 0
  await pane.press({ key: 'file' })
  expect(host.length).toBe(0)
})

test('in the strip above the prompt, says how to see the picture large', async ($, on) => {
  fakeHost(on, WINDOWS, ['/p/a.png'])
  const reply = await mount($, '![one](D:/p/a.png)')
  const pane = await mountPane($, 80, 5, 'inline')
  await reply.press({ key: 'zoom-0' })
  expect(await pane.find({ type: 'Image' })).toBeUndefined()
  expect(await pane.find({ type: 'Text', text: 'Clear the prompt, then click the picture again to see it large' })).toBeDefined()
  expect(await pane.find({ key: 'file' })).toBeDefined()
})

test('stretches the small copy when the large one cannot be made', async ($, on) => {
  fakeHost(on, WINDOWS, ['/p/a.png'], { cell: CELL, failsBig: true })
  const reply = await mount($, '![one](D:/p/a.png)')
  const pane = await mountPane($)
  await reply.press({ key: 'zoom-0' })
  const shown = await pane.find({ type: 'Image', key: 'big' })
  expect(shown?.props.source).toEqual({ png: THUMB })
  expect([shown?.props.columns, shown?.props.rows]).toEqual([51, 41])
})

test('macOS: a large copy over 2 MiB is made again, smaller, and only a complete one gets its name', async ($, on) => {
  const partBytes = [100, 8 * 1024 * 1024, 1024 * 1024]
  const host = fakeHost(on, MAC, ['/work/a.jpg'], { size: [4000, 3000], partBytes })
  const reply = await mount($, '![one](/work/a.jpg)')
  host.length = 0
  await reply.press({ key: 'zoom-0' })
  expect(host.filter(a => a.includes('-Z')).map(a => a[5])).toEqual(['2560', '1216']) // 2560 * 0.95 * sqrt(2 / 8)
  const part = host.at(-2)?.at(-1) ?? ''
  expect(part).toMatch(/\.part\.png$/)
  expect(host.at(-1)).toEqual(['/bin/mv', part, part.replace('.part', '')])
})
