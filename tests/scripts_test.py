"""Tests of scripts/prepare.py and scripts/follow.py: python tests/scripts_test.py, on Windows, with numpy and Pillow.
Opens no window and starts no helper: the picture of the terminal window is made here."""
import contextlib, io, json, os, runpy, sys, tempfile, time
from unittest import mock

SCRIPTS = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'scripts')
temp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
os.environ['TEMP'] = temp.name
sys.dont_write_bytecode = True
sys.path.insert(0, SCRIPTS)
import numpy as np
from PIL import Image, ImageDraw
import follow

DARK = (follow.DARK,) * 3

def file(name, image=None, text=''):
    path = os.path.join(temp.name, name)
    if image: image.save(path)
    else:
        with open(path, 'w') as f: f.write(text)
    return path

def prepare(path, columns=100, terminals=()):
    """The rows prepare.py prints, or what it says when it gives up. terminals: whether each herdr is in Windows Terminal"""
    with mock.patch('subprocess.Popen'), mock.patch.object(sys, 'argv', ['prepare.py', path, str(columns), '30']), \
         mock.patch.object(follow, 'herdrs', lambda: range(len(terminals))), mock.patch.object(follow, 'attached', lambda i: terminals[i]), \
         contextlib.redirect_stdout(io.StringIO()) as out:
        try: runpy.run_path(os.path.join(SCRIPTS, 'prepare.py'))
        except (SystemExit, OSError) as e: return str(e)
    return json.loads(out.getvalue())

def screen(pieces, rows=45, cols=150):
    """The characters of a screen with the rows of some pictures on it: (row, column, picture rows)"""
    chars = np.full((rows, cols), ord(' '), np.uint16)
    for y, x, drawn in pieces:
        for i, runs in enumerate(drawn):
            text = ''.join(t for t, color in runs)
            chars[y + i, x:x + len(text)] = [ord(c) for c in text]
    return chars

def look(chars, place, known=None, isFront=True):
    """What locate() finds in a window whose cells are at place: x, y, cell width, cell height. isFront: whether herdr's
    tab is in front. Second, what it finds when the window has another size by then"""
    (ox, oy, cw, ch), (rows, cols), noise = place, chars.shape, np.random.default_rng(1)
    width, height = ox + cols * cw + 26, oy + rows * ch + 11
    window = np.zeros((height, width, 4), np.uint8)
    window[:, :, :3], window[:oy - 8, :, :3] = DARK, 46
    segs = follow.segments(chars)
    for y in range(rows):
        for x in noise.integers(0, cols, 12): window[oy + y * ch + 3:oy + y * ch + ch - 4, ox + x * cw + 1:ox + x * cw + cw - 1, :3] = 200  # text
    for y, x, number, n, count in segs if isFront else []:
        for i in range(count):
            for c, color in enumerate(follow.picture(number)['blur'][n + i]):
                window[oy + (y + i) * ch:oy + (y + i + 1) * ch, ox + (x + c) * cw:ox + (x + c + 1) * cw, :3] = color[::-1]
    def rect(hwnd, r): r._obj.right, r._obj.bottom = width, height
    with mock.patch.object(follow, 'Canvas', lambda w, h: mock.Mock(pixels=window)), mock.patch.object(follow, 'u', mock.Mock(GetWindowRect=rect)):
        return follow.locate(1, (width, height, chars.shape), segs, known), follow.locate(1, (width - 1, height, chars.shape), segs, known)

plain = lambda w, h, color: Image.new('RGB', (w, h), color)
photo = Image.effect_noise((30, 19), 90).convert('RGB').resize((900, 560), Image.BICUBIC)
icon = plain(48, 48, DARK); ImageDraw.Draw(icon).ellipse((6, 6, 42, 42), fill=(230, 70, 60))
glass = Image.new('RGBA', (900, 560)); ImageDraw.Draw(glass).ellipse((300, 100, 600, 460), fill=(90, 160, 240, 255))  # mostly clear
dot = Image.new('RGBA', (900, 560)); ImageDraw.Draw(dot).ellipse((400, 200, 500, 300), fill=(250, 200, 60, 255))

# Only the formats the mod is for, whatever the name of the file
assert 'cannot identify' in prepare(file('eps.png', text='%!PS-Adobe-3.0 EPSF-3.0\n%%BoundingBox: 0 0 9 9\n%%EndComments\n'))
for ending in 'png', 'jpg', 'gif', 'bmp', 'webp': assert len(prepare(file('ok.' + ending, photo))) == 30, ending

# Drawn when a herdr is in Windows Terminal or none has a window, not when all are in other terminals
red = file('red.png', plain(900, 560, 'red'))
for terminals in (), (None,), (True,), (False, True), (None, True): assert isinstance(prepare(red, terminals=terminals), list), terminals
for terminals in (False,), (None, False): assert 'not in Windows Terminal' in prepare(red, terminals=terminals), terminals

# A picture keeps its number, another picture or width gets one of its own. Copies not used for 30 days go, with their numbers
number = lambda drawn: ord(drawn[0][-1][0][-1])
assert number(prepare(red)) == number(prepare(red)) != number(prepare(red, 50))
others = [prepare(file('%d.png' % i, plain(40, 40, (i, 90, 90)))) for i in range(30)]
assert len({number(o) for o in others}) == 30
old = number(prepare(red)) - follow.NUMBER
for ending in 'json', 'png': os.utime(os.path.join(follow.folder, '%d.%s' % (old, ending)), (time.time() - 31 * 86400,) * 2)
prepare(file('new.png', photo))
assert not os.path.exists(os.path.join(follow.folder, '%d.png' % old))
with open(os.path.join(follow.folder, 'numbers.json')) as f: assert old not in json.load(f).values()

# Rows are found whole, cut by the edge of a pane, side by side and down to two cells. Other private-use characters are not
drawn, tiny = prepare(file('photo.png', photo)), prepare(file('tiny.png', plain(16, 16, 'yellow')))
assert [sum(len(t) for t, color in runs) for runs in tiny] == [2]
chars = screen([(3, 4, drawn), (40, 2, tiny), (40, 120, tiny)])
chars[35, 10:40], chars[36, 5:9] = 0xE0B0, [0xE001, 0xE0B0, 0xE001, 0xE001]
a, b = number(drawn) - follow.NUMBER, number(tiny) - follow.NUMBER
assert follow.segments(chars) == [[3, 4, a, 0, 30], [40, 2, b, 0, 1], [40, 120, b, 0, 1]]
assert follow.segments(np.vstack([chars[10:20], chars[:3]])) == [[0, 4, a, 7, 10]]

# Pictures keep their proportions, whatever their size. Width and height of what is not dark, with cells of 9 x 19
def shown(width, height):
    n = number(prepare(file('size.png', plain(width, height, 'white')))) - follow.NUMBER
    light = follow.canvas(n, (9, 19)).pixels[:, :, 0] > 128
    return light.any(axis=0).sum().item(), light.any(axis=1).sum().item()
for size in (48, 48), (16, 16), (900, 560), (70, 300): assert shown(*size) == size, (size, shown(*size))
for (width, height), (w, h) in {(4000, 1000): (900, 225), (1000, 4000): (142, 570), (3, 2000): (1, 570), (2000, 3): (900, 1)}.items():
    assert abs(shown(width, height)[0] - w) <= 1 and abs(shown(width, height)[1] - h) <= 1, (width, height, shown(width, height))

# The place of the cells is found to the pixel, or not at all, and no picture is laid over another tab
for name, image in ('photo', photo), ('plain', plain(900, 560, 'red')), ('icon', icon), ('glass', glass), ('dot', dot), ('line', plain(900, 24, (90, 90, 90))), ('tiny', plain(16, 16, 'yellow')):
    chars = screen([(6, 9, prepare(file('place.png', image)))])
    for place in (16, 49, 8, 16), (17, 50, 9, 19), (20, 62, 12, 25), (24, 73, 11, 23):
        assert look(chars, place) == (place, None), (name, place, look(chars, place))
        assert look(chars, place, known=place)[0] == place, name
        assert look(chars, place, known=place, isFront=False)[0] is look(chars, place, isFront=False)[0] is None, name
assert look(screen([(6, 9, prepare(file('dark.png', plain(900, 560, DARK))))]), (17, 50, 9, 19))[0] is None

# Only the last pictures stay in memory
for o in others + others[:9]: follow.picture(number(o) - follow.NUMBER)
prepare(file('more.png', photo))
assert len(follow.pictures) <= follow.KEPT
print('ok')
