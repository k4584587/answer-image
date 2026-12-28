"""prepare.py <picture> <max columns> <max rows>: saves a copy for follow.py, starts it, and prints the rows to draw."""
import ctypes, json, os, subprocess, sys
from ctypes import wintypes as w
import numpy as np
from PIL import Image

CELL_W, CELL_H = 9, 19  # a cell of Windows Terminal's default font in pixels, for the proportions
MAX_PIXELS = 100_000_000  # as in register.tsx
SLOTS, ROWS = 192, 32  # follow.py reads the same numbers from the marker characters
path, max_cols, max_rows = sys.argv[1], int(sys.argv[2]), min(ROWS, int(sys.argv[3]))
folder = os.path.join(os.environ['TEMP'], 'claude-answer-image', 'herdr')
os.makedirs(folder, exist_ok=True)

im = Image.open(path)
if im.width * im.height > MAX_PIXELS: sys.exit('too many pixels')
im = im.convert('RGBA')
s = min(max_cols * CELL_W / im.width, max_rows * CELL_H / im.height, 1)
cols, rows = max(1, round(im.width * s / CELL_W)), max(1, round(im.height * s / CELL_H))
flat = Image.new('RGB', im.size, (12, 12, 12))
flat.paste(im, mask=im.getchannel('A'))
flat.thumbnail((cols * CELL_W * 2, rows * CELL_H * 2), Image.LANCZOS)

# What is under the picture, seen for an instant while it catches up with the scrolling: one color per cell,
# as runs of [cells, color]. Neighbors that look the same share a run
blur = np.array(flat.resize((cols, rows), Image.BOX)).astype(int)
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
# When they run out, the picture used longest ago gives up its own
k = ctypes.WinDLL('kernel32')
k.CreateMutexW.restype = w.HANDLE
k.WaitForSingleObject.argtypes = [w.HANDLE, w.DWORD]
k.WaitForSingleObject(k.CreateMutexW(None, False, 'claude-answer-image-slots'), 0xFFFFFFFF)  # freed when this ends
try:
    with open(os.path.join(folder, 'slots.json')) as f: slots = json.load(f)
except (OSError, ValueError): slots = {}
key = '%s|%s|%d' % (path, os.path.getmtime(path), cols)
slot = slots.pop(key, None)
if slot is None:
    free = set(range(SLOTS)) - set(slots.values())
    slot = min(free) if free else slots.pop(next(iter(slots)))
slots[key] = slot
save('slots.json', dump(slots))
save('%d.png' % slot, lambda to: flat.save(to, 'PNG'))
save('%d.json' % slot, dump({'columns': cols, 'lines': lines}))

follow = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'follow.py')
subprocess.Popen([sys.executable, follow], creationflags=0x00000008, close_fds=True, cwd=folder,
                 stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
print(json.dumps({'base': 0xE000 + slot * ROWS, 'lines': lines}))  # private-use characters, one for each row
