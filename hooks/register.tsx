import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Shot } from '../types'

// Draws the markdown pictures of a reply, ![alt](path to an image file), under that message.
// A click opens the picture in a full-window pane, where the other pictures of the conversation are one key away.
// A terminal that cannot draw pictures gets a button for each instead, which opens the file in the system's image viewer.
// herdr in Windows Terminal gets the button and the picture: scripts/follow.py lays it over rows this file draws for it.
// /pic turns the pictures off and on for the conversation.
//
// The engine's Image element does the drawing (Kitty graphics). It is given bytes, not a file name, so it also works in
// terminals that refuse to read files. One message holds at most 2 MiB of them, so a reduced PNG copy is drawn.
const MAX_COLS = 60
const MAX_ROWS = 20
const EDGE = 720 // longest side of the copy under a reply, in pixels. Larger is sharper, but fewer fit in one reply
const BIG_EDGE = 2560 // longest side of the copy in the pane. Photos usually stop at 1400-2000 because of BUDGET
const BUDGET = 2 * 1024 * 1024 // what Image takes in one drawing (a message, or the pane), all pictures together
const MAX_BYTES = 64 * 1024 * 1024 // larger files are left alone
const MAX_PIXELS = 100_000_000 // a small file can unpack to gigabytes
// ![alt](path): the path as it is, or in <angle brackets>. As it is, it may hold one level of paired parentheses
const PICTURE = /!\[([^\]\n]*)\]\(\s*(?:<([^<>\n]+)>|((?:[^()<>\n]|\([^()<>\n]*\))+?))\s*\)/g
const IMAGE_FILE = /\.(?:png|jpe?g|gif|bmp|webp)$/i
const CELL = { plugin: 'engine', key: 'cellPixels' } as const
// herdr: the largest picture, in cells. scripts/prepare.py takes at most 32 rows
const LAID_COLS = 100
const LAID_ROWS = 30
const LAID_STEP = 10 // widths go in steps: dragging the edge of a window would otherwise make a copy for every column
// draw: the terminal has Kitty graphics. open: it has not, so a picture is a button that opens the file.
// lay: as open, and in herdr in Windows Terminal the picture is also laid over the reply
type Mode = 'draw' | 'open' | 'lay'
const SHOWN = {
  draw: 'This terminal draws local image files: the picture appears as a preview under that message.',
  open: 'This terminal cannot draw pictures, so the person gets a button under that message that opens the file in their image viewer.',
  lay: 'The person gets a button under that message that opens the file in their image viewer, and in Windows Terminal may also see the picture there.',
}
// What Claude is told. Without it, replies hold no markdown pictures and there is nothing to show
const how = (mode: Mode) =>
  `When there is a picture the person should look at (a render, a screenshot, a generated or edited image), show it by putting a markdown image on a line of its own in the reply: ![short description](absolute path of the file). ${SHOWN[mode]} It works for PNG, JPG, GIF and BMP files that exist on this computer, at most 3 in one reply. Write the path plainly: not in backticks or a code block, and not URL-encoded.`
// Told to Claude alone when /pic is used, because the system prompt cannot change in the middle of a conversation
const OFF_NOTE =
  'The person turned picture previews off for this conversation (/pic). Do not put markdown images in replies; give an image file as its plain path.'
const COMMAND = 'pic'
// Whether pictures are off. Kept with the transcript: a resumed conversation keeps it, /clear turns pictures on again
const OFF = atom({ plugin: 'answer-image', key: 'isOff' } as const, false)
const PANE = 'picture'
const ZOOM = atom({ plugin: 'answer-image', key: 'zoom' } as const, { shots: [], index: 0, sharp: [] })

type Pic = { png: string; w: number; h: number }
type Cell = { width: number; height: number } | undefined
// The rows under a laid picture, as runs of [text, color]. The text is private-use characters by which follow.py finds them
type Place = [string, string][][]

let cwd = ''
const pics = new Map<string, Promise<Pic | undefined>>()
const retried = new Set<string>()
const places = new Map<string, Promise<Place | undefined>>()

const isWindows = async ($: EngineInterface) => (await $.env.get('OS')) === 'Windows_NT'

// How pictures are shown here; undefined when they are not.
// ponytail: no Linux, it ships no image tool. Add one here, in shrink() and in openFile() to support it
async function modeOf($: EngineInterface): Promise<Mode | undefined> {
  if (!(await isWindows($)) && !(await $.fs.exists('/usr/bin/sips'))) return undefined
  if ((await $.env.get('TERM_PROGRAM')) === 'ghostty' || (await $.env.get('KITTY_WINDOW_ID')) !== undefined) return 'draw'
  if (await $.env.get('SSH_CONNECTION')) return undefined // across ssh the file would open on the other machine
  return (await isWindows($)) && (await $.env.get('TERM_PROGRAM')) === 'herdr' ? 'lay' : 'open'
}

// Makes a path absolute: drops file://, and reads a relative path from the folder the session started in
function absolute(raw: string) {
  const p = raw.trim().replace(/^file:\/\/\/(?=[A-Za-z]:)|^file:\/\//, '').replace(/\\/g, '/')
  if (/^([A-Za-z]:)?\//.test(p)) return p
  return cwd ? `${cwd.replace(/\\/g, '/').replace(/\/$/, '')}/${p}` : undefined
}

// The pictures a text names: absolute path and alt text
const picturesIn = (text: string): Shot[] =>
  [...text.matchAll(PICTURE)].flatMap(m => {
    const raw = m[2] ?? m[3] ?? ''
    const path = IMAGE_FILE.test(raw.trim()) ? absolute(raw) : undefined
    return path ? [{ path, alt: m[1] || 'image' }] : []
  })

function hash(s: string) {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193)
  return (h >>> 0).toString(16).padStart(8, '0')
}

// The image file at a path, or undefined. A reply can repeat text from anywhere, so:
// a link counts as the file it leads to (x.png may lead to a program), and the engine refuses network paths by throwing
async function imageAt($: EngineInterface, path: string) {
  const stat = await $.fs.stat(path, { resolve: true }).catch(() => undefined)
  return stat?.kind === 'file' && stat.size <= MAX_BYTES && IMAGE_FILE.test(stat.realPath ?? '') ? stat : undefined
}

// Runs a PowerShell script. Paths go in by environment variable, never in the script: PowerShell also ends a string at
// a curly quote, so a file name could otherwise carry a command. Started by full path, so no project folder supplies its own
const powershell = async ($: EngineInterface, script: string, env: Record<string, string>) =>
  $.process.run(
    [`${(await $.env.get('SystemRoot')) ?? 'C:\\Windows'}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`, '-NoProfile', '-NonInteractive', '-Command', script],
    { env },
  )

// Makes a PNG copy, reduced to `edge` pixels on its longest side and to BUDGET bytes (never enlarged), with what the system
// ships. dst is written only when the copy is complete, so an interrupted run leaves nothing half done there
async function shrink($: EngineInterface, src: string, dir: string, dst: string, edge: number) {
  if (await isWindows($)) {
    const script = [
      `$ErrorActionPreference='Stop'`,
      `Add-Type -AssemblyName System.Drawing`,
      `[IO.Directory]::CreateDirectory($env:PIC_DIR) | Out-Null`,
      `$i=[Drawing.Image]::FromFile($env:PIC_IN)`,
      `if ([long]$i.Width*$i.Height -gt ${MAX_PIXELS}) { throw 'too many pixels' }`,
      `$m=[Math]::Max($i.Width,$i.Height)`,
      `$e=[Math]::Min($m,${edge})`,
      `do { $w=[Math]::Max(1,[int][Math]::Round($i.Width*$e/$m))`,
      `$h=[Math]::Max(1,[int][Math]::Round($i.Height*$e/$m))`,
      `$b=New-Object Drawing.Bitmap $w,$h`,
      `$g=[Drawing.Graphics]::FromImage($b)`,
      `$g.InterpolationMode='HighQualityBicubic'`,
      `$a=New-Object Drawing.Imaging.ImageAttributes`,
      `$a.SetWrapMode('TileFlipXY')`,
      `$g.DrawImage($i,(New-Object Drawing.Rectangle 0,0,$w,$h),0,0,$i.Width,$i.Height,'Pixel',$a)`,
      `$o=New-Object IO.MemoryStream`,
      `$b.Save($o,[Drawing.Imaging.ImageFormat]::Png)`,
      `$e*=0.95*[Math]::Sqrt(${BUDGET}/$o.Length) } while ($o.Length -gt ${BUDGET})`,
      `[IO.File]::WriteAllBytes($env:PIC_OUT,$o.ToArray())`,
    ].join('; ')
    await powershell($, script, { PIC_IN: src, PIC_DIR: dir, PIC_OUT: dst })
  } else {
    await $.process.run(['/bin/mkdir', '-p', dir])
    // sips -Z also enlarges a small picture up to that size, so it is used only when the picture is larger
    const { stdout } = await $.process.run(['/usr/bin/sips', '-g', 'pixelWidth', '-g', 'pixelHeight', src])
    const side = (k: string) => Number(new RegExp(`${k}: (\\d+)`).exec(stdout)?.[1])
    const [w, h] = [side('pixelWidth'), side('pixelHeight')]
    if (w * h > MAX_PIXELS) return
    const longest = Math.max(w, h) // NaN when sips did not say: then reduce
    const part = dst.replace(/\.png$/, '.part.png')
    let max = edge
    for (let tries = 0; tries < 4; tries++) {
      await $.process.run(['/usr/bin/sips', '-s', 'format', 'png', ...(longest <= max ? [] : ['-Z', String(max)]), src, '--out', part])
      const { size } = await $.fs.stat(part)
      if (size <= BUDGET) {
        await $.process.run(['/bin/mv', part, dst])
        return
      }
      max = Math.floor(Math.min(max, longest || max) * 0.95 * Math.sqrt(BUDGET / size))
    }
  }
}

// Has scripts/prepare.py save the picture for follow.py and say which rows to draw. Fails without Python, numpy or Pillow,
// and when herdr is in another terminal than Windows Terminal.
// where.exe looks in PATH alone: started by name, a python.exe in the project folder could run instead
async function prepare($: EngineInterface, path: string, columns: number): Promise<Place | undefined> {
  const where = `${(await $.env.get('SystemRoot')) ?? 'C:\\Windows'}\\System32\\where.exe`
  const python = (await $.process.run([where, '$PATH:python.exe'])).stdout.split(/\r?\n/)[0] ?? ''
  if (!/^[A-Za-z]:\\/.test(python)) return undefined
  const ran = await $.process.run([python, `${$.plugin.root}/scripts/prepare.py`, path, String(columns), String(LAID_ROWS)])
  return ran.exitCode === 0 ? JSON.parse(ran.stdout) : undefined
}

// The rows for one picture, made once per width for the same file. A failure is tried once more, as in picture()
async function placeOf($: EngineInterface, path: string, mtimeMs: number, columns: number) {
  const key = `${path}|${mtimeMs}|${columns}`
  const making = places.get(key) ?? prepare($, path, columns).catch(() => undefined)
  places.set(key, making)
  const place = await making
  if (!place && !retried.has(key)) {
    retried.add(key)
    places.delete(key)
  }
  return place
}

// Opens the original in the system's image viewer
async function openFile($: EngineInterface, path: string) {
  if (!(await imageAt($, path))) return
  await ((await isWindows($))
    ? powershell($, 'Invoke-Item -LiteralPath $env:PIC_IN', { PIC_IN: path })
    : $.process.run(['/usr/bin/open', path])
  ).catch(() => {})
}

// Reads the copy, making it first if needed: its PNG bytes and size. undefined when it could not be made
async function load($: EngineInterface, src: string, mtimeMs: number, edge: number): Promise<Pic | undefined> {
  const temp = ((await isWindows($)) ? await $.env.get('TEMP') : await $.env.get('TMPDIR')) ?? '/tmp'
  const dir = `${temp.replace(/\\/g, '/').replace(/\/$/, '')}/claude-answer-image`
  const dst = `${dir}/${hash(`${src}|${mtimeMs}|${edge}`)}.png`
  try {
    if (!(await $.fs.exists(dst))) await shrink($, src, dir, dst, edge)
    const { base64: png } = await $.fs.read(dst, { as: 'bytes' })
    const b = Uint8Array.fromBase64(png.slice(0, 32)) // the first 24 bytes: signature and IHDR (width, height)
    const u32 = (i: number) => (((b[i] ?? 0) << 24) | ((b[i + 1] ?? 0) << 16) | ((b[i + 2] ?? 0) << 8) | (b[i + 3] ?? 0)) >>> 0
    const isPng = b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47
    return isPng && u32(16) > 0 && u32(20) > 0 ? { png, w: u32(16), h: u32(20) } : undefined
  } catch {
    return undefined
  }
}

// The copy of one image file, made once per size for the same file (path and modification time)
async function picture($: EngineInterface, path: string, edge = EDGE) {
  const stat = await imageAt($, path)
  if (!stat) return undefined // not remembered: the file may appear later
  const key = `${path}|${stat.mtimeMs}|${edge}`
  let pic = pics.get(key)
  if (!pic) {
    pic = load($, path, stat.mtimeMs, edge)
    pics.set(key, pic)
    const oldest = pics.keys().next().value
    if (pics.size > 16 && oldest !== undefined) pics.delete(oldest)
    const made = pic
    // A failure is tried once more, because the draw that asked may have been cancelled. A second failure stays
    void made.then(p => {
      if (!p && !retried.has(key) && pics.get(key) === made) {
        retried.add(key)
        pics.delete(key)
      }
    })
  }
  return pic
}

// The box of cells that keeps the proportions and fills maxCols x maxRows. cell: one cell in pixels, taken as 1:2 when unknown
function box({ w, h }: Pic, maxCols: number, maxRows: number, cell: Cell) {
  const tall = cell ? cell.height / cell.width : 2
  const columns = Math.max(1, Math.round((tall * maxRows * w) / h))
  return columns <= maxCols
    ? { columns, rows: maxRows }
    : { columns: maxCols, rows: Math.max(1, Math.round((maxCols * h) / w / tall)) }
}

// Makes the large copy of the picture in the pane (about a second, once). Until then the pane stretches the small one
async function sharpen($: EngineInterface, { shots, index }: { shots: readonly Shot[]; index: number }) {
  const path = shots[index]?.path
  if (!path || !(await picture($, path, BIG_EDGE))) return
  await update($, ZOOM, z => (z.sharp.includes(path) ? z : { ...z, sharp: [...z.sharp, path] }))
}

// Opens the clicked picture in the pane, with every picture the replies named, in order, to step through
async function zoomIn($: EngineInterface, picked: Shot) {
  const rows = await $.session.messages()
  const named = rows.flatMap(r => (r.role === 'assistant' ? picturesIn(r.text) : []))
  const all = [...new Map([...named, picked].map(s => [s.path, s])).values()] // one entry per file, where it came first
  const found = await Promise.all(all.map(s => imageAt($, s.path)))
  const shots = all.filter((s, i) => found[i] || s.path === picked.path) // the clicked one stays even if it is gone, to say so
  const index = shots.findIndex(s => s.path === picked.path)
  const zoom = await update($, ZOOM, z => ({ ...z, shots, index }))
  // With a draft in the prompt the engine gives no full pane: a side pane when wide, a strip above the prompt when narrow.
  // rows: as tall as that strip can be
  await $.ui.open({ id: PANE, title: 'Picture', placement: 'full', closeOnEscape: true, rows: 255 })
  await sharpen($, zoom)
}

// Steps to the next or previous picture, around the ends
const step = async ($: EngineInterface, by: number) =>
  sharpen($, await update($, ZOOM, z => ({ ...z, index: (z.index + by + z.shots.length) % z.shots.length })))

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    cwd = e.cwd
    if (await modeOf($)) {
      await $.command.register({
        name: COMMAND,
        description: 'Turn the pictures in replies on or off, for this conversation',
        argumentHint: '[on|off]',
        immediate: true,
      })
    }
    return next(e)
  })

  // /pic switches, /pic on and /pic off set. Any other word changes nothing and gets the usage
  on('command.run', { command: COMMAND }, async ($, e) => {
    const want = e.args.trim().toLowerCase()
    if (!['', 'on', 'off'].includes(want)) {
      const now = (await read($, OFF)) ? 'off' : 'on'
      return { text: `Nothing changed. Reply pictures are ${now}. Use /pic on or /pic off`, isTextDisplayOnly: true }
    }
    const isOff = await update($, OFF, was => (want === 'off' ? true : want === 'on' ? false : !was), { lasts: 'transcript' })
    return isOff
      ? { text: 'Reply pictures are off for this conversation. To turn them on: /pic on', isTextDisplayOnly: true, context: [OFF_NOTE] }
      : {
          text: 'Reply pictures are on',
          isTextDisplayOnly: true,
          context: [`The person turned picture previews on for this conversation (/pic). ${how((await modeOf($)) ?? 'draw')}`],
        }
  })

  // Only for a conversation with a person in a terminal. One that already started keeps its system prompt
  on('prompt.compose', async ($, e, next) => {
    const prompt = await next(e)
    const isChat = e.surfaces.includes('terminal') && !e.traits.includes('print') && !e.traits.includes('bare')
    const mode = isChat ? await modeOf($) : undefined
    if (!mode || (await read($, OFF))) return prompt
    return { sections: [...prompt.sections, { id: 'answer-image:pictures', scope: 'session', text: `# Pictures in replies\n${how(mode)}` }] }
  })

  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) => {
    const row = await next(e)
    if (e.surface !== 'terminal') return row
    const found = picturesIn(e.props.text)
    const mode = found.length > 0 ? await modeOf($) : undefined
    // Reading OFF here is what redraws the message when /pic changes it
    if (!mode || (await read($, OFF))) return row
    if (mode !== 'draw') {
      const there = await Promise.all(found.map(s => imageAt($, s.path)))
      const files = found.filter((_, i) => there[i])
      if (files.length === 0) return row
      const room = Math.floor(((e.viewport?.columns ?? 80) - 6) / LAID_STEP) * LAID_STEP
      const columns = Math.max(LAID_STEP, Math.min(LAID_COLS, room))
      const laid: Place[] = []
      for (const [i, s] of found.entries()) {
        const stat = there[i]
        const place = mode === 'lay' && stat ? await placeOf($, s.path, stat.mtimeMs, columns) : undefined
        if (place) laid.push(place)
      }
      const { Box, Button, Text } = $.ui.resolve(e)
      return (
        <Box flexDirection="column">
          {row}
          <Box flexDirection="column" marginLeft={2}>
            {laid.map((p, i) => (
              <Box key={`laid-${i}`} flexDirection="column" marginTop={1}>
                {p.map((runs, r) => (
                  <Text key={`row-${r}`}>
                    {runs.map(([text, color], c) => (
                      <Text key={`run-${c}`} color={color} backgroundColor={color}>{text}</Text>
                    ))}
                  </Text>
                ))}
              </Box>
            ))}
            {e.viewport?.isFullscreen === false ? (
              <Text dimColor>To open pictures with a click, type /tui fullscreen</Text>
            ) : (
              files.map((s, i) => <Button key={`open-${i}`} onPress={() => openFile($, s.path)}>{`▣ Open ${s.alt}`}</Button>)
            )}
          </Box>
        </Box>
      )
    }
    const cell = (await $.state.get(CELL)).value
    const maxCols = Math.max(8, Math.min(MAX_COLS, (e.viewport?.columns ?? 80) - 4))
    const shown: { shot: Shot; png: string; columns: number; rows: number }[] = []
    let left = BUDGET
    for (const shot of found) {
      const pic = await picture($, shot.path)
      const bytes = pic ? Math.ceil(pic.png.length * 0.75) : 0
      if (!pic || bytes > left) continue
      left -= bytes
      // A small picture is not drawn larger than it is
      const maxRows = Math.max(1, Math.min(MAX_ROWS, Math.ceil(pic.h / (cell?.height ?? 20))))
      shown.push({ shot, png: pic.png, ...box(pic, maxCols, maxRows, cell) })
    }
    if (shown.length === 0) return row
    const { Box, Button, Image } = $.ui.resolve(e)
    return (
      <Box flexDirection="column">
        {row}
        {shown.map((p, i) => (
          // A button that holds a picture keeps one column at its left for the hover bar, hence a margin of one and not two
          <Box key={`pic-box-${i}`} marginLeft={1}>
            <Button key={`zoom-${i}`} label={`Enlarge ${p.shot.alt}`} plain onPress={() => zoomIn($, p.shot)}>
              <Image key={`pic-${i}`} source={{ png: p.png }} columns={p.columns} rows={p.rows} alt={p.shot.alt} />
            </Button>
          </Box>
        ))}
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    const { shots, index, sharp } = await read($, ZOOM)
    const shot = shots[index]
    if (e.surface !== 'terminal' || !shot) return next(e)
    // The picture fills what is left of the hover column and the bottom row (Image takes up to 255 cells a side)
    const [maxCols, maxRows] = [e.props.bodyColumns, e.props.scroll.bodyRows].map(n => Math.max(1, Math.min(255, n - 1))) as [number, number]
    // In the strip above the prompt it would be smaller than under the reply: say how to see it large instead
    const isCramped = e.props.placement === 'inline' && maxRows < MAX_ROWS
    const pic = isCramped ? undefined : await picture($, shot.path, sharp.includes(shot.path) ? BIG_EDGE : EDGE)
    const size = pic && box(pic, maxCols, maxRows, (await $.state.get(CELL)).value)
    const { Box, Button, Image, Text } = $.ui.resolve(e)
    const isMany = shots.length > 1
    // The buttons stay in one place (bottom left) whatever the picture, so Next can be clicked again and again.
    // Digits as hotkeys: with a non-Latin input method on, letter keys arrive as other characters
    return (
      <Box flexDirection="column">
        <Box height={isCramped ? undefined : maxRows} alignItems="center" justifyContent="center">
          {size ? (
            <Box>
              <Button key="shot" label="Close" plain onPress={() => $.ui.close({ id: PANE })}>
                <Image key="big" source={{ png: pic.png }} columns={size.columns} rows={size.rows} alt={shot.alt} />
              </Button>
            </Box>
          ) : (
            <Text dimColor>{isCramped ? 'Clear the prompt, then click the picture again to see it large' : 'This picture cannot be opened'}</Text>
          )}
        </Box>
        <Box gap={2}>
          <Button key="file" plain hotkey="1" onPress={() => openFile($, shot.path)}>Open original</Button>
          {isMany && <Button key="prev" plain hotkey="2" onPress={() => step($, -1)}>Previous</Button>}
          {isMany && <Button key="next" plain hotkey="3" onPress={() => step($, 1)}>Next</Button>}
          <Text dimColor wrap="truncate-end">{`${isMany ? `${index + 1}/${shots.length} ` : ''}${shot.alt} · ${shot.path.split('/').pop()}`}</Text>
        </Box>
      </Box>
    )
  })
}
