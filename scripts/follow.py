"""follow.py: lays the pictures over their marker rows in the herdr window, as click-through windows just above it.
Nothing is written to the terminal: two writers on one screen break each other's escape codes. One runs at a time.
Ends when herdr does. Log and process id: %TEMP%/claude-answer-image/laid/follow.log"""
import ctypes, json, os, time, traceback
from ctypes import wintypes as w
import numpy as np
from PIL import Image

QUIET = 0.004  # seconds without a change: herdr sends one screen in several pieces
# The marker characters, all private-use. The first cell of a row says which row of its picture it is, the others which picture
ROW, NUMBER, END = 0xE000, 0xE020, 0xF900
KEPT = 32  # pictures held in memory
DARK = 12  # red, green and blue of an empty terminal, and of what prepare.py puts under a clear picture
TERMINAL = 'CASCADIA_HOSTING_WINDOW_CLASS'  # the windows of Windows Terminal
folder = os.path.join(os.environ['TEMP'], 'claude-answer-image', 'laid')
k = ctypes.WinDLL('kernel32', use_last_error=True)
u = ctypes.WinDLL('user32', use_last_error=True)
g = ctypes.WinDLL('gdi32')

class CharInfo(ctypes.Structure):
    _fields_ = [('ch', ctypes.c_ushort), ('attr', w.WORD)]
class Info(ctypes.Structure):
    _fields_ = [('size', w._COORD), ('cur', w._COORD), ('attr', w.WORD), ('win', w.SMALL_RECT), ('max', w._COORD)]
class Process(ctypes.Structure):
    _fields_ = [('size', w.DWORD), ('usage', w.DWORD), ('pid', w.DWORD), ('heap', ctypes.c_size_t), ('module', w.DWORD),
                ('threads', w.DWORD), ('parent', w.DWORD), ('priority', w.LONG), ('flags', w.DWORD), ('exe', w.WCHAR * 260)]
class Header(ctypes.Structure):
    _fields_ = [('size', w.DWORD), ('width', w.LONG), ('height', w.LONG), ('planes', w.WORD), ('bits', w.WORD), ('rest', w.DWORD * 6)]

k.CreateMutexW.restype = k.CreateFileW.restype = k.OpenProcess.restype = k.CreateToolhelp32Snapshot.restype = w.HANDLE
k.Process32FirstW.argtypes = k.Process32NextW.argtypes = [w.HANDLE, w.LPVOID]
k.CloseHandle.argtypes = [w.HANDLE]
k.CreateFileW.argtypes = [w.LPCWSTR, w.DWORD, w.DWORD, w.LPVOID, w.DWORD, w.DWORD, w.HANDLE]
k.GetConsoleScreenBufferInfo.argtypes = [w.HANDLE, w.LPVOID]
k.ReadConsoleOutputW.argtypes = [w.HANDLE, w.LPVOID, w._COORD, w._COORD, w.LPVOID]
k.WaitForSingleObject.argtypes = [w.HANDLE, w.DWORD]
u.CreateWindowExW.restype = u.GetWindow.restype = u.GetAncestor.restype = k.GetConsoleWindow.restype = w.HWND
u.CreateWindowExW.argtypes = [w.DWORD, w.LPCWSTR, w.LPCWSTR, w.DWORD] + [ctypes.c_int] * 4 + [w.HWND, w.HMENU, w.HINSTANCE, w.LPVOID]
u.GetWindow.argtypes = u.GetAncestor.argtypes = [w.HWND, w.UINT]
u.GetClassNameW.argtypes = [w.HWND, w.LPWSTR, ctypes.c_int]
u.SetWindowPos.argtypes = [w.HWND, w.HWND] + [ctypes.c_int] * 4 + [w.UINT]
u.ShowWindow.argtypes = [w.HWND, ctypes.c_int]
u.DestroyWindow.argtypes = [w.HWND]
u.UpdateLayeredWindow.argtypes = [w.HWND, w.HDC, w.LPVOID, w.LPVOID, w.HDC, w.LPVOID, w.DWORD, w.LPVOID, w.DWORD]
u.PrintWindow.argtypes = [w.HWND, w.HDC, w.UINT]
u.SetProcessDpiAwarenessContext.argtypes = [ctypes.c_void_p]
g.CreateCompatibleDC.restype = w.HDC
g.CreateCompatibleDC.argtypes = [w.HDC]
g.CreateDIBSection.restype = w.HBITMAP
g.CreateDIBSection.argtypes = [w.HDC, w.LPVOID, w.UINT, w.LPVOID, w.HANDLE, w.DWORD]
g.SelectObject.argtypes = [w.HDC, w.HGDIOBJ]
g.DeleteDC.argtypes = [w.HDC]
g.DeleteObject.argtypes = [w.HGDIOBJ]

def log(s):
    with open(os.path.join(folder, 'follow.log'), 'a', encoding='utf-8') as f:
        f.write('%s [%d] %s%s' % (time.strftime('%H:%M:%S'), os.getpid(), s, chr(10)))

def herdrs():
    p = Process(ctypes.sizeof(Process))
    snap = k.CreateToolhelp32Snapshot(2, 0)
    more, pids = k.Process32FirstW(snap, ctypes.byref(p)), []
    while more:
        if p.exe.lower() == 'herdr.exe': pids.append(p.pid)
        more = k.Process32NextW(snap, ctypes.byref(p))
    k.CloseHandle(snap)
    return pids

def terminal():
    """The window of the terminal that shows the console this process is attached to: it owns the console's hidden one"""
    return u.GetAncestor(k.GetConsoleWindow(), 3)

def attached(pid):
    """Attaches to the console of a herdr. None: it has none (the server). Else whether Windows Terminal shows it"""
    k.FreeConsole()
    if not k.AttachConsole(pid) or not k.GetConsoleWindow(): return None
    name = ctypes.create_unicode_buffer(40)
    u.GetClassNameW(terminal(), name, 40)
    return name.value == TERMINAL

def attach():
    """The herdr window's process. Waits for one while only the server runs, since closing the window leaves
    the conversations open. None when herdr has ended"""
    while True:
        pids = herdrs()
        for pid in pids:
            if attached(pid): return k.OpenProcess(0x00100000, False, pid)
        if not pids: return None
        time.sleep(1)

def screen(h):
    i = Info()
    if not k.GetConsoleScreenBufferInfo(h, ctypes.byref(i)): return None
    cols, rows = i.win.Right - i.win.Left + 1, i.win.Bottom - i.win.Top + 1
    buf = (CharInfo * (cols * rows))()
    area = w.SMALL_RECT(i.win.Left, i.win.Top, i.win.Right, i.win.Bottom)
    if not k.ReadConsoleOutputW(h, buf, w._COORD(cols, rows), w._COORD(0, 0), ctypes.byref(area)): return None
    return np.frombuffer(buf, np.uint16).reshape(rows, cols, 2)[:, :, 0]

class Canvas:
    """A memory bitmap that both numpy and Windows can use."""
    def __init__(self, width, height):
        self.dc, bits = g.CreateCompatibleDC(None), ctypes.c_void_p()
        head = Header(40, width, -height, 1, 32)
        self.bitmap = g.CreateDIBSection(self.dc, ctypes.byref(head), 0, ctypes.byref(bits), None, 0)
        self.old = g.SelectObject(self.dc, self.bitmap)
        self.pixels = np.ctypeslib.as_array(ctypes.cast(bits, ctypes.POINTER(ctypes.c_ubyte)), (height, width, 4))
    def __del__(self):
        g.SelectObject(self.dc, self.old); g.DeleteObject(self.bitmap); g.DeleteDC(self.dc)

pictures = {}  # the one used longest ago first
def picture(number):
    path = os.path.join(folder, '%d.json' % number)
    try: stamp = os.path.getmtime(path)
    except OSError: return pictures.get(number)
    p = pictures.pop(number, None)
    if not p or p['stamp'] != stamp:
        with open(path) as f: p = json.load(f)
        p['blur'] = np.array([[list(bytes.fromhex(c[1:])) for n, c in runs for _ in range(n)] for runs in p['lines']], np.int16)
        p['stamp'], p['canvas'], p['cell'] = stamp, None, None
    pictures[number] = p
    if len(pictures) > KEPT: del pictures[next(iter(pictures))]
    return p

def canvas(number, cell):
    p = picture(number)
    if p['cell'] != cell:
        size = (p['columns'] * cell[0], len(p['lines']) * cell[1])
        p['canvas'], p['cell'] = Canvas(*size), cell
        im = np.array(Image.open(os.path.join(folder, '%d.png' % number)).resize(size, Image.LANCZOS))
        p['canvas'].pixels[:, :, :3], p['canvas'].pixels[:, :, 3] = im[:, :, ::-1], 255
    return p['canvas']

def segments(chars):
    """Pieces of pictures on the screen: [row, column, number, first line, lines], rows and columns from 0"""
    found, cols = [], chars.shape[1]
    for y, x in np.argwhere((chars[:, :-1] >= ROW) & (chars[:, :-1] < NUMBER)).tolist():
        n, number = int(chars[y, x]) - ROW, int(chars[y, x + 1]) - NUMBER
        p = picture(number) if 0 <= number < END - NUMBER else None
        if not p or n >= len(p['lines']) or x + p['columns'] > cols: continue
        if (chars[y, x + 1:x + p['columns']] != chars[y, x + 1]).any(): continue
        for s in found:
            if s[1:3] == [x, number] and s[0] + s[4] == y and s[3] + s[4] == n: s[4] += 1; break
        else: found.append([y, x, number, n, 1])
    return found

def edges(colors):
    """Up to 60 cells that tell where a piece of a picture is, as (row, column, color): those with a neighbor of another
    color, the outermost ones among them. Around the piece the terminal is taken to be dark"""
    p = np.pad(colors, ((1, 1), (1, 1), (0, 0)), constant_values=DARK)
    around = p[:-2, 1:-1], p[2:, 1:-1], p[1:-1, :-2], p[1:-1, 2:]
    cells = np.argwhere(np.any([(abs(colors - a) > 8).any(axis=2) for a in around], axis=0))
    if not len(cells): return []
    outer = [f(cells[:, i]) for f in (np.argmin, np.argmax) for i in (0, 1)]
    return [(y, x, colors[y, x]) for y, x in cells[[*outer, *np.random.default_rng(0).permutation(len(cells))[:56]]].tolist()]

def locate(hwnd, basis, segs, known):
    """Finds the size and place of the text cells inside the window by the known colors of the marker cells.
    With a place already known, only tells whether the markers are still seen there (another tab may be in front)"""
    width, height, (rows, cols) = basis
    r = w.RECT(); u.GetWindowRect(hwnd, ctypes.byref(r))
    if (r.right - r.left, r.bottom - r.top) != (width, height) or min(width, height) < 100: return None  # just resized
    at = [(y + i, x + c, color) for y, x, number, n, count in segs for i, c, color in edges(picture(number)['blur'][n:n + count])]
    if not at: return None  # as dark as the terminal: the rows look like the picture by themselves
    shot = Canvas(width, height)
    u.PrintWindow(hwnd, shot.dc, 2)
    img = shot.pixels[:, :, 2::-1].astype(np.int16)

    def fit(ox, oy, cw, ch, across=1, down=1):
        """How many of the cells have their color, from 0 to 1, for each place from ox, oy on"""
        seen = np.zeros((down, across), int)
        for y, x, want in at:
            for py, px in ((oy + y * ch, ox + x * cw), (oy + y * ch + ch - 1, ox + x * cw + cw - 1)):  # opposite corners
                seen += (abs(img[py:py + down, px:px + across] - want) <= 8).all(axis=2)
        return seen / (2 * len(at))

    if not known:
        # Smaller cells also fit inside a picture of one color, so the largest that fit are the right ones. And when more
        # than one place fits, as for a picture that looks like its surroundings, none is taken
        best = 0.85
        for cw in range(width // cols, max(4, (width - 70) // (cols + 1)) - 1, -1):
            for ch in range(height // rows, max(8, (height - 90) // (rows + 1)) - 1, -1):
                seen = fit(0, 0, cw, ch, min(40, width - cols * cw + 1), min(100, height - rows * ch + 1))
                if seen.max() > best:
                    best, spots = seen.max(), np.argwhere(seen == seen.max()).tolist()
                    known = (spots[0][1], spots[0][0], cw, ch) if len(spots) == 1 else None
    # Dark cells look the same in any tab. Of the others, some may be selected or covered
    at = [a for a in at if abs(a[2] - DARK).max() > 8]
    return known if known and fit(*known) > 0.5 else None

def main():
    mutex = k.CreateMutexW(None, False, 'claude-answer-image-laid')
    if ctypes.get_last_error() == 183: return
    u.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))
    ctypes.WinDLL('winmm').timeBeginPeriod(1)
    while True:
        herdr = attach()
        if not herdr: return log('herdr ended')
        k.SetConsoleCtrlHandler(None, True)
        log('started')
        follow(herdr)
        k.CloseHandle(herdr)
        log('window closed')

def follow(herdr):
    h = k.CreateFileW('CONOUT$', 0xC0000000, 3, None, 3, 0, None)
    overlays, shown, home, place, known, basis, places, was_away = [], [], terminal(), None, None, None, {}, False
    named, renamed, moved, check = '', 0, 0, 0
    last, changed, segs, state, msg = None, 0, [], None, w.MSG()

    while k.WaitForSingleObject(herdr, 2 if segs else 15) == 258:
        while u.PeekMessageW(ctypes.byref(msg), None, 0, 0, 1): u.DispatchMessageW(ctypes.byref(msg))
        chars, t = screen(h), time.perf_counter()
        if chars is None: continue
        raw = chars.tobytes()
        if raw != last: last, changed, fresh = raw, t, True
        if fresh:
            if t - changed < QUIET: continue
            before, segs, fresh = segs, segments(chars), False
            if segs != before: moved = t

        # Where the window is, and whether the markers are still seen in it
        r, title = w.RECT(), ctypes.create_unicode_buffer(200)
        away = bool(u.IsIconic(home))
        if not away:
            u.GetWindowRect(home, ctypes.byref(r)); u.GetWindowTextW(home, title, 200)
            size = (r.right - r.left, r.bottom - r.top, chars.shape)
            if size != basis: basis, place, known, check = size, None, places.get(size), 0
            if was_away: renamed, check = t, 0
            if title.value != named: named, renamed, check = title.value, t, 0  # likely another tab
        was_away = away
        if segs and not away and t > check and t - moved > (0.1 if place else 0):
            home = terminal()  # the tab may have been moved to another window
            found = locate(home, basis, segs, known)
            now, t = screen(h), time.perf_counter()
            if now is not None and segments(now) == segs:  # else it moved while being looked at: look again
                if found and not known:
                    known = places[basis] = found
                    log('cells at %s' % (found,))
                place, check = found, t + (0.2 if t - renamed < 1 else 1)

        visible = segs if place and not away else []
        new = (r.left, r.top, place, [tuple(s) for s in visible], [picture(s[2])['stamp'] for s in visible])
        if new != state:
            state = new
            while len(overlays) < len(visible):  # layered, click-through, never focused, not on the taskbar
                overlays.append(u.CreateWindowExW(0x080800A0, 'Static', 'chat picture', 0x80000000, 0, 0, 1, 1, None, None, None, None))
            for hwnd, (y, x, slot, n, count) in zip(overlays, visible):
                ox, oy, cw, ch = place
                to, size, src = w.POINT(r.left + ox + x * cw, r.top + oy + y * ch), w.SIZE(picture(slot)['columns'] * cw, count * ch), w.POINT(0, n * ch)
                u.UpdateLayeredWindow(hwnd, None, ctypes.byref(to), ctypes.byref(size), canvas(slot, (cw, ch)).dc, ctypes.byref(src), 0, None, 4)
                u.ShowWindow(hwnd, 8)
            for hwnd in overlays[len(visible):]: u.ShowWindow(hwnd, 0)
            shown = overlays[:len(visible)]

        # Keep them right above the terminal, so that other windows cover both
        above, near = home, set()
        for _ in shown:
            above = u.GetWindow(above, 3)
            near.add(above)
        if near != set(shown):
            above = u.GetWindow(home, 3)
            while above in shown: above = u.GetWindow(above, 3)
            for hwnd in shown: u.SetWindowPos(hwnd, above, 0, 0, 0, 0, 0x0013)
    for hwnd in overlays: u.DestroyWindow(hwnd)
    k.CloseHandle(h)

if __name__ == '__main__':
    try: main()
    except Exception: log(traceback.format_exc())
