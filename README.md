# answer-image

**A Claude Code mod that shows the pictures in Claude's replies right in the terminal.** When Claude shows you a render, a screenshot or a chart, you see the picture under the reply instead of only its path. Click it to see it full window. In a terminal that cannot draw pictures, such as Windows Terminal, you get a button that opens each one in your image viewer.

![A Claude Code reply in a terminal with two pictures drawn below the text](docs/inline.png)

## What you need

- **Claude Code** in a terminal. Tested with 2.1.358.
- **macOS or Windows.** Linux is not supported yet: the mod works with tools that only macOS and Windows ship.

There is nothing else to install, except for [herdr on Windows](#herdr-on-windows). What you see depends on the terminal:

| Terminal | A picture in a reply is |
| --- | --- |
| [Ghostty](https://ghostty.org) and [kitty](https://sw.kovidgoyal.net/kitty/), both on macOS, and terminals that identify themselves as Ghostty and draw Kitty graphics | **Drawn** under the reply, with the full-window view |
| [herdr](https://herdr.dev) in Windows Terminal, with Python, numpy and Pillow | **Laid over** the reply, with the button below it |
| Windows Terminal, Apple Terminal, WezTerm, VS Code and the rest | **A button**, `[ ▣ Open … ]`, that opens it in your image viewer |

There is no official Ghostty or kitty for Windows, so **on Windows expect the button**, unless you use herdr. Windows Terminal shows pictures only as Sixel, which Claude Code mods cannot send.

## Install

At the prompt of Claude Code in a terminal:

```
/plugin install answer-image --marketplace k4584587/answer-image
```

Answer `y` to add the marketplace, then pick a scope. Or from a shell:

```sh
claude plugin install answer-image --marketplace k4584587/answer-image
```

Then start a new conversation, or type `/pic on` in the open one. Claude is told how to show pictures when a conversation starts, so one that is already open does not know until you do.

To update:

```sh
claude plugin marketplace update answer-image
claude plugin update answer-image@answer-image
```

To remove it: `claude plugin uninstall answer-image@answer-image`

## Use

Ask for something with a picture in it, for example `Show me ~/Pictures/example.png`. Claude writes it as a markdown image, `![alt](path)`, and the mod shows it below the message.

Clicks, on a picture or on a button, need Claude Code's fullscreen layout: type `/tui fullscreen`.

### Full window

In a terminal that draws pictures, click one. The other pictures of the conversation are one key away.

![One picture filling the terminal window, with buttons below it](docs/pane.png)

| Key | Action |
| --- | --- |
| `1` | Open the original in your image viewer |
| `2` / `3` | Previous / next picture of the conversation |
| Esc, or click the picture | Close |

If there is a draft in the prompt, Claude Code gives the picture a side pane or a short strip instead of the full window.

### herdr on Windows

In [herdr](https://herdr.dev) inside Windows Terminal, pictures also appear in the chat. This needs Python on your `PATH` with two packages:

```sh
python -m pip install numpy pillow
```

Without them, or with herdr in another terminal, you get the button alone.

The mod draws a blurred stand-in under the reply, and a small helper lays the real picture over it in a window of its own that lets clicks through. The helper writes nothing to the terminal, so scrolling and dragging do not break the picture up. While you scroll fast, an edge of the stand-in can show for a moment. There is no full-window view here, and with more than one herdr window open only one shows the pictures.

### On and off

| Command | What it does |
| --- | --- |
| `/pic off` | Hides the pictures of this conversation and tells Claude to give plain paths |
| `/pic on` | Shows them again |
| `/pic` | Switches between the two |

The choice belongs to the conversation. It is kept when you resume, and `/clear` turns pictures on again.

`/pic off` hides pictures at once, even while Claude is working. Claude itself hears about it when that turn ends.

## Good to know

- PNG, JPG, GIF (as a still) and BMP work. WebP works on macOS only.
- Paths can be absolute or relative to the folder the session started in, and can hold spaces, parentheses and non-Latin characters.
- One reply holds 2 MiB of pictures, a limit of Claude Code. Pictures are reduced to 720 pixels to fit, and those that do not fit are left out.
- A photo stored on its side may be drawn on its side.
- The mod adds a short paragraph to Claude's system prompt, so that Claude knows it can show pictures.
- If you see only the alt text where the picture should be, the terminal was slow to answer when Claude Code started. Restart Claude Code to get pictures again.

## What it can reach

A mod runs with your permissions, so here is all this one does. The code is [`hooks/register.tsx`](hooks/register.tsx) and, for herdr on Windows only, the two Python files in [`scripts`](scripts).

| Access | Why |
| --- | --- |
| Reads the image files a reply names | To draw them. Nothing is sent to Claude |
| Reads the messages of the conversation | To step through its pictures in the full window |
| Runs `sips`, `mkdir` and `mv` (macOS) or Windows PowerShell | To make reduced copies |
| Runs `open` (macOS) or `Invoke-Item` (Windows) | Only when you click a button to open a picture |
| Writes to `claude-answer-image` in your temporary folder | The reduced copies. For herdr, also a list of the paths of those pictures. They stay until the system cleans that folder. Those for herdr are also deleted once they have not been used for 30 days, the next time a picture is shown |
| herdr on Windows: runs `where.exe` and your Python | To find Python, prepare a picture and start the helper |
| herdr on Windows: a helper that keeps running until herdr ends | Reads the text on herdr's screen and takes pictures of the Windows Terminal window, to find where the pictures go. It keeps neither. Its log holds times, cell sizes and errors |
| Network | None |

A reply can repeat text from a file or web page you do not control. So the mod passes paths to PowerShell as data and never as part of a command, starts system tools by their full path, does not touch network paths such as `\\server\share\x.png`, follows links and accepts only real image files, and skips files over 64 MB or 100 megapixels. The pictures are still decoded by macOS, Windows and your terminal, so a flaw in those decoders would apply here too.

## Develop

```sh
git clone https://github.com/k4584587/answer-image
claude --plugin-dir ./answer-image      # try it
claude plugin test ./answer-image       # run the tests
python answer-image/tests/scripts_test.py   # those of the Python part, on Windows
claude plugin validate ./answer-image   # check what the engine would refuse
```

## Credits

The full-window view was inspired by [inline-image-preview](https://github.com/jeanfbrito/inline-image-preview) by Jean Brito. That mod also draws pictures as colored blocks in terminals without Kitty graphics, so have a look at it if yours is one of them.

## License

[MIT](LICENSE)
