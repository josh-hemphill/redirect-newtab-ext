"""Operate only the disposable Chrome window on a GitHub-hosted Windows desktop."""
import os
import sys
import time
from pathlib import Path

if os.environ.get("RUNNER_ENVIRONMENT") != "github-hosted" or os.environ.get("RUNNER_OS") != "Windows":
    sys.exit("Requires a hosted Windows desktop")

import win32con
import win32gui
import win32process
from pywinauto import Desktop, keyboard, timings

action, pid, *args = sys.argv[1:]
pid = int(pid)


def foreground(kind="Chrome_WidgetWin_1"):
    hwnd = win32gui.GetForegroundWindow()
    # Chrome can host the shell picker in a child utility process.
    owner = hwnd
    while owner and win32process.GetWindowThreadProcessId(owner)[1] != pid and kind == "#32770":
        owner = win32gui.GetWindow(owner, win32con.GW_OWNER)
    if not owner or win32process.GetWindowThreadProcessId(owner)[1] != pid or win32gui.GetClassName(hwnd) != kind:
        raise RuntimeError("Unexpected foreground window")
    return hwnd


if action == "folder":
    for attempt in range(150):
        try:
            hwnd = foreground("#32770")
            break
        except RuntimeError:
            time.sleep(0.1)
    else:
        sys.exit("PickerUnavailable")
    dialog = Desktop(backend="win32").window(handle=hwnd)
    dialog.wait("visible enabled", timeout=15)
    path = str(Path(args[0]).resolve(strict=True))
    # The shell can reset the field while restoring its last folder. Only
    # resubmit a verified path to the original, still-foreground picker.
    for attempt in range(3):
        time.sleep(0.5)
        if attempt and not win32gui.IsWindowVisible(hwnd):
            break
        if foreground("#32770") != hwnd:
            sys.exit("PickerChanged")
        edits = [edit for edit in dialog.descendants(class_name="Edit") if edit.is_visible()]
        if not edits:
            continue
        field = max(edits, key=lambda edit: edit.rectangle().top)
        field.set_edit_text(path)
        time.sleep(0.2)
        if field.window_text() != path:
            continue
        if foreground("#32770") != hwnd:
            sys.exit("PickerChanged")
        dialog.child_window(control_id=1, class_name="Button").click()
        try:
            dialog.wait_not("visible", timeout=3)
            break
        except timings.TimeoutError:
            continue
    else:
        sys.exit("PickerDidNotAcceptPath")
elif action == "keep":
    window = Desktop(backend="uia").window(handle=foreground())
    for button in window.descendants(control_type="Button", title="Keep it"):
        foreground()
        button.invoke()
        break
elif action == "type":
    foreground()
    keyboard.send_keys("^t", pause=0, vk_packet=False)
    time.sleep(float(args[0]))
    foreground()
    keyboard.send_keys("https://typed.test/", pause=0.015)
    foreground()
    keyboard.send_keys("{ENTER}")
else:
    raise ValueError("Unknown action")
