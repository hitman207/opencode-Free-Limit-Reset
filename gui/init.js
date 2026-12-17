const plugin = require("@opencode/plugin")

module.exports = plugin.defineWindow((ctx) => {
  const Store = ctx.GetService("Store")
  const I18n = ctx.GetService("I18n")
  const Server = ctx.GetService("Server")

  // Read the auto-reset flag from store (synced with server state.json)
  const autoReset = Store.Value("autoReset", { enabled: false })

  // Run the WARP reset command on the current session
  const runReset = async () => {
    const session = ctx.sessions.current ? ctx.sessions.current() : null
    if (session) {
      await ctx.session.command({ sessionID: session.id, name: "warpkit-warp-restart", text: "" })
    }
  }

  // Composer command
  ctx.AddCommand({
    id: "warp-reset",
    title: I18n.T("warpkit.warp"),
    description: I18n.T("warpkit.warp.tooltip"),
    bind: "ctrl+w",
    run: runReset,
  })

  // TitlebarItem — reset button
  ctx.AddTitlebarItem({
    id: "warp-reset",
    show: () => ({
      label: I18n.T("warpkit.warp"),
      title: I18n.T("warpkit.warp.tooltip"),
      icon: "warp-reset",
    }),
    run: runReset,
  })

  // TitlebarItem — auto-reset toggle (pressed style + ON/OFF label)
  ctx.AddTitlebarItem({
    id: "warp-autoreset",
    show: () => ({
      label: autoReset.get().enabled ? I18n.T("warpkit.autoreset.on") : I18n.T("warpkit.autoreset.off"),
      title: I18n.T("warpkit.autoreset.tooltip"),
      icon: autoReset.get().enabled ? "warp-auto-on" : "warp-auto-off",
      pressed: autoReset.get().enabled,
    }),
    run: async () => {
      const next = !autoReset.get().enabled
      autoReset.set({ enabled: next })
      try {
        const result = await Server.RpcAsync("focuscode.warp", "setAutoReset", { enabled: next })
        autoReset.set({ enabled: Boolean(result && result.enabled) })
      } catch (_) {
        autoReset.set({ enabled: !next })
      }
    },
  })
})