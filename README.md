# ScreenInk

ScreenInk lets you annotate a Windows workstation display from a Surface Pro. The Surface runs the drawing pad in a browser. The workstation shows the ink in a click-through overlay so you can keep using the apps underneath.

## Set up

1. Run `ScreenInk.exe` on the Windows workstation and select the display you want to annotate.
2. Connect the Surface to the same trusted local network. Open the address shown in ScreenInk in Edge or Chrome, then enter the connection code. You can also use **Copy Surface link** to copy an address with the code included.
3. In your meeting app, share the entire selected display so the capture can include the overlay.
4. Draw on the Surface. Press **Ctrl+Alt+D** on the workstation or use **Hide overlay** in the pad to hide the overlay. Use **Show overlay** to restore it.

## Drawing pad

- **Drawing tools** include a pressure-sensitive pen, lines, arrows, rectangles, ellipses, text, and an eraser. Set stroke width, ink color, and shape fill in the toolbar. To add text, type it first, then tap where it should appear.
- **Undo**, **Redo**, and **Clear** update the workstation overlay. Clear can be undone.
- **Full screen** floats the toolbar over the pad. Drag the dotted grip to move it, or focus the grip and use the arrow keys. Select **−** for a single row, then drag the right-hand **↔** grip to change its width (or focus it and use Left/Right). Controls that don't fit are under **More (⋯)**. Select **+** to restore the full toolbar, or **Exit full screen** to return to the normal pad.
- **Mirror overlay ink** keeps completed annotations visible on the pad and follows changes made on the workstation. The browser remembers this setting. Reloading can restore ink from the current workstation session.
- **Show screen** takes one snapshot of the selected workstation display and places it behind the drawing area. Turn it off and back on to capture a fresh image. If you switch workstation displays, turn it on again to capture the new display.
- **Zoom and pan** with two fingers on the pad. Spread or pinch to zoom, and move both fingers together to pan. **Reset zoom** returns to the full display. The screenshot and ink zoom together, and pen strokes still land at the corresponding workstation coordinates.
- **Finger drawing** enables touch drawing when you want to use a finger alongside the stylus.

Ink history is held in memory for the current workstation session. Screen previews are requested through the paired local connection and held in the browser tab. Use ScreenInk on a trusted network.

## Troubleshooting

- **The Surface cannot connect.** Keep ScreenInk running, use the workstation's network address, and check whether Windows Firewall allows ScreenInk on the private network. The app listens on TCP port `18765`. The address `127.0.0.1` is for testing on the workstation itself.
- **The code is rejected.** Use the current code shown in ScreenInk. Restarting the workstation app generates a new code.
- **Meeting participants cannot see the ink.** Check that you are sharing the same entire display selected in ScreenInk and that the overlay is on.
- **Screen capture fails.** Try again with the workstation unlocked and the intended display selected. The browser snapshot flow was tested with fixture images because Windows blocked desktop capture in the development test session.

## Build from source

Extract `ScreenInk-source.zip` on Windows. From the extracted folder, run:

```powershell
.\Build.ps1
```

The build script uses the Windows .NET Framework C# compiler and embeds the browser assets in the resulting `ScreenInk.exe`.
