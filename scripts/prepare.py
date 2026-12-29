"""prepare.py <picture> <max columns> <max rows>: saves a copy for follow.py, starts it, and prints the rows to draw."""
import json, math, os, random, subprocess, sys, time
import numpy as np
from PIL import Image
sys.dont_write_bytecode = True  # leaves nothing in the folder of the mod
import follow

CELL_W, CELL_H = 9, 19  # a cell of Windows Terminal's default font in pixels, for the proportions
MAX_PIXELS = 100_000_000  # as in register.tsx
FORMATS = ['PNG', 'JPEG', 'GIF', 'BMP', 'WEBP']  # by content, not by name: Pillow would hand an EPS file to Ghostscript
DAYS = 30  # copies not used for this long are deleted
ROWS, NUMBERS = follow.NUMBER - follow.ROW, follow.END - follow.NUMBER
folder, k = follow.folder, follow.k
path, max_cols, max_rows = sys.argv[1], int(sys.argv[2]), min(ROWS, int(sys.argv[3]))

# In another terminal follow.py cannot lay the picture, and the rows would stay a blur. With no window of herdr open now,
# the next one is taken to be in Windows Terminal
shown = [follow.attached(pid) for pid in follow.herdrs()]
k.FreeConsole()
if False in shown and True not in shown: sys.exit('herdr is not in Windows Terminal')

im = Image.open(path, formats=FORMATS)
if im.width * im.height > MAX_PIXELS: sys.exit('too many pixels')
im = im.convert('RGBA')
s = min(max_cols * CELL_W / im.width, max_rows * CELL_H / im.height, 1)
cols = max(2, min(max_cols, math.ceil(im.width * s / CELL_W)))  # two at least: a mark for the row, one for the picture
rows = min(max_rows, math.ceil(im.height * s / CELL_H))
dark = (follow.DARK,) * 3
flat = Image.new('RGB', im.size, dark)
flat.paste(im, mask=im.getchannel('A'))
flat.thumbnail((max(1, im.width * s * 2), max(1, im.height * s * 2)), Image.LANCZOS)
# On whole cells without stretching it: what it does not fill of the last ones stays dark
per = max(flat.size) / (max(im.size) * s)  # its pixels for one on the screen
full = Image.new('RGB', (round(cols * CELL_W * per), round(rows * CELL_H * per)), dark)
full.paste(flat)

# What is under the picture, seen for an instant while it catches up with the scrolling: one color per cell,
# as runs of [cells, color]. Neighbors that look the same share a run
blur = np.array(full.resize((cols, rows), Image.BOX)).astype(int)
lines = []
for y in range(rows):
    runs = []
    for c in blur[y]:
        if runs and abs(c - runs[-1][1]).max() <= 5: runs[-1][0] += 1
        else: runs.append([1, c])
    lines.append([[n, '#%02x%02x%02x' % tuple(c)] for n, c in runs])

def save(name, write):
    write(os.path.join(folder, name + '.new'))
    os.replace(os.path.join(folder, name + '.new'), os.path.join(folder, name))

def dump(value):
    def write(to):
        with open(to, 'w') as f: json.dump(value, f)
    return write

# Every picture has a number, which its marker characters carry. All conversations share the numbers, so one at a time.
# A new one is picked at random, because one given up lately can still be on some screen. When they run out, the picture
# used longest ago gives up its own
os.makedirs(folder, exist_ok=True)
k.WaitForSingleObject(k.CreateMutexW(None, False, 'claude-answer-image-numbers'), 0xFFFFFFFF)  # freed when this ends
kept = set()
for f in os.scandir(folder):
    try:
        if f.stat().st_mtime < time.time() - DAYS * 86400:
            os.remove(f)
            continue
    except OSError: pass  # in use
    kept.add(f.name)
try:
    with open(os.path.join(folder, 'numbers.json')) as f: numbers = json.load(f)
except (OSError, ValueError): numbers = {}
numbers = {key: n for key, n in numbers.items() if '%d.json' % n in kept}
key = '%s|%s|%d' % (path, os.path.getmtime(path), cols)
number = numbers.pop(key, None)
if number is None:
    free = set(range(NUMBERS)) - set(numbers.values())
    number = random.choice(list(free)) if free else numbers.pop(next(iter(numbers)))
numbers[key] = number
save('numbers.json', dump(numbers))
save('%d.png' % number, lambda to: full.save(to, 'PNG'))
save('%d.json' % number, dump({'columns': cols, 'lines': lines}))

subprocess.Popen([sys.executable, os.path.abspath(follow.__file__)], creationflags=0x00000008, close_fds=True, cwd=folder,
                 stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

# The rows, as runs of [text, color]
drawn = []
for y, runs in enumerate(lines):
    text = chr(follow.ROW + y) + chr(follow.NUMBER + number) * (cols - 1)
    drawn.append([])
    for n, color in runs:
        drawn[-1].append([text[:n], color])
        text = text[n:]
print(json.dumps(drawn))
