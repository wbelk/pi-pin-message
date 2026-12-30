# Pin a message in pi or omp

Bookmark a reply or an earlier prompt without rewinding the conversation. Pins stay in the session where you created them. They are separate from tree labels and whole-session bookmarks.

## Use it

| Command | Action |
| --- | --- |
| `/pin-message add` | Enter a title for the latest assistant reply with visible text on the active branch. In omp, this stops at `/clear`; use `pick` for earlier messages. |
| `/pin-message add Architecture review` | Save that reply immediately with the title `Architecture review`. No quotes needed. |
| `/pin-message pick` | Choose a previous user or assistant message, newest first, then enter a title. |
| `/pin-message` | Browse saved pins, newest first. |

Every new pin needs a **nonblank title**. Use **↑/↓** to select a message and **Enter** to continue. **Esc** cancels without saving, including at the title prompt. Existing pins keep their titles.

In the browser, **Enter** opens a pin, **r** renames it and **d** removes it immediately, not the message. A blank or cancelled rename keeps the old title.

**Date added** is the local calendar date you first pinned the message (YYYY-MM-DD), not the time it was written. **Pin name** shows the title. The muted **Entry ID** on the right identifies the original message. Narrow windows hide the ID first. Pinning the same message again updates its title without changing its date or position. Removing and re-adding starts a new pin.

## Install or upgrade

Choose **one installation method per host**. Run the command for [pi](https://pi.dev/) or [omp](https://github.com/can1357/oh-my-pi) in your shell. Both install globally by default. Restart the host and type `/pin-message` to open the browser. Neither host requires the other or tmux.

Switching methods? Remove the old installation first to avoid registering the command twice. Your pins stay in their original sessions.

### npm (recommended)

Use the published `pi-pin-message` release once it's available on npm.

| Host | Install | Update | Remove |
| --- | --- | --- | --- |
| pi | `pi install npm:pi-pin-message` | `pi update npm:pi-pin-message` | `pi remove npm:pi-pin-message` |
| omp | `omp install pi-pin-message` | `omp plugin upgrade pi-pin-message` | `omp plugin uninstall pi-pin-message` |

### GitHub

To follow the default branch of [wbelk/pi-pin-message](https://github.com/wbelk/pi-pin-message) instead of npm releases, install Git and use the matching source below.

| Host | Install | Update | Remove |
| --- | --- | --- | --- |
| pi | `pi install git:github.com/wbelk/pi-pin-message` | `pi update git:github.com/wbelk/pi-pin-message` | `pi remove git:github.com/wbelk/pi-pin-message` |
| omp | `omp install github:wbelk/pi-pin-message` | `omp plugin upgrade pi-pin-message` | `omp plugin uninstall pi-pin-message` |

### Manual symlinks (local development)

Keep the checkout in a permanent location. Link only the host's entry directory, not the repository root. Both entry directories need `shared/` alongside them.

```sh
git clone https://github.com/wbelk/pi-pin-message.git
cd pi-pin-message
```

From the **root of the checkout**, run the block for your host.

#### pi

```sh
mkdir -p "$HOME/.pi/agent/extensions"
ln -s "$PWD/pi" "$HOME/.pi/agent/extensions/pin-message"
```

#### omp

```sh
mkdir -p "$HOME/.omp/agent/extensions"
ln -s "$PWD/omp" "$HOME/.omp/agent/extensions/pin-message"
```

To update, pull changes in this checkout and restart the host. For local edits, reload extensions where supported or restart.

To remove or move a link, inspect it with `readlink "$HOME/.pi/agent/extensions/pin-message"` or `readlink "$HOME/.omp/agent/extensions/pin-message"`. Only if it points to this plugin, run `unlink` on that global link. Never replace an unrelated link or directory. If you moved the checkout, recreate the link from its new location.

## Read a pin

Use **↑/↓**, **Page Up/Down**, **Home** and **End** to scroll. **Esc** closes the reader and returns to the conversation, not the list.

- In a compatible cmux terminal with `cmux` and `bun` on the executable search path, a right-hand pane opens. Focus the left pane to keep typing. Open another pin to reuse the reader from the top. With the reader focused, use cmux's native **Cmd+Shift+Enter** to toggle zoom.
- Without a usable pane, the same message opens fullscreen automatically. The fullscreen reader needs no separate Bun installation. If you expected a split, check that the host was started inside cmux, that both executables are available there, and that the cmux control socket is accessible. The split integration targets cmux 0.64.7 and Bun 1.3.14.

## Storage and troubleshooting

Only bookmark metadata is appended to the native session. Reading resolves the original message without copying it to a database, clipboard or model prompt. An unavailable message cannot be recovered from its pin; remove the stale pin with **d**. Switching, cloning or forking does not transfer pins to a different session. pi and omp do not synchronize pins.

Temporary sessions lose pins on exit. In a new pi session, a pin works immediately but the first disk save can wait for an assistant reply. In omp the extension requests a save immediately. If a write would create another branch, return to the active conversation tip before editing pins. In omp, edit from the session's owning instance.

If a save fails, the browser shows the last confirmed pins. Fix the storage problem first. In omp, repeat the edit to retry the save. In pi, reopen the saved session before continuing, check the pins, then repeat any missing edit. Reloading extensions alone does not reopen the session.
