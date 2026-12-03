-- Append to ~/.config/hypr/autostart.lua (Omarchy / Hyprland Lua config).
-- Life Memory relay: keep Chrome (with the paired relay extension) running from login,
-- opened on Google Photos, quietly on workspace 9. See docs/SETUP_HANDOFF.md.
hl.on("hyprland.start", function()
  hl.exec_cmd(o.launch("google-chrome-stable https://photos.google.com/"), { workspace = "9 silent" })
end)
