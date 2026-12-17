const plugin = require("@opencode/plugin")

module.exports = plugin.defineWindow((ctx) => {
  const Store = ctx.GetService("Store")
  const I18n = ctx.GetService("I18n")
  const Server = ctx.GetService("Server")

  // Persistent auto-reset flag. The app's own code uses Store.Value(...) with
  // Get()/Set(). The store read can lag behind a write, so the BUTTON renders
  // from a plugin-local variable; the store is write-only persistence.
  const autoReset = Store.Value("autoReset", { enabled: false })
  let autoOn = false

  // The host re-runs a contribution's show() after any signal the plugin
  // fires, so this signal is what makes the toggle re-render instantly.
  const refresh = ctx.CreateSignal()

  const fire = () => {
    try { refresh.Fire() } catch (_) {}
  }

  const storeSet = (enabled) => {
    try {
      const s = autoReset
      if (s && typeof s.Set === "function") s.Set({ enabled })
      else if (s && typeof s.set === "function") s.set({ enabled })
      else if (s && typeof s.update === "function") s.update((draft) => { draft.enabled = enabled })
    } catch (_) {}
  }

  const setBoth = (enabled) => {
    autoOn = enabled
    storeSet(enabled)
    fire()
  }

  // Pull the real server flag once so ON/OFF starts correct.
  const sync = async () => {
    try {
      const result = await Server.RpcAsync("focuscode.warp", "getAutoReset", {})
      if (result && result.ok && result.json && typeof result.json.enabled === "boolean") {
        setBoth(Boolean(result.json.enabled))
      }
    } catch (_) {}
  }
  void sync()

  // Run the WARP reset command on the current session
  const runReset = async () => {
    try {
      const session = ctx.sessions && ctx.sessions.current ? ctx.sessions.current() : null
      if (session) {
        await ctx.session.command({ sessionID: session.id, name: "warpkit-warp-restart", text: "" })
      }
    } catch (_) {}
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
    show: () => {
      // Reading Version() subscribes this show() to the signal.
      try { refresh.Version() } catch (_) {}
      const on = autoOn
      return {
        label: on ? I18n.T("warpkit.autoreset.on") : I18n.T("warpkit.autoreset.off"),
        title: I18n.T("warpkit.autoreset.tooltip"),
        icon: on ? "warp-auto-on" : "warp-auto-off",
        pressed: on,
      }
    },
    run: async () => {
      const next = !autoOn
      setBoth(next)
      try {
        const result = await Server.RpcAsync("focuscode.warp", "setAutoReset", { enabled: next })
        if (result && result.ok && result.json && typeof result.json.enabled === "boolean") {
          setBoth(Boolean(result.json.enabled))
        }
      } catch (_) {
        // Keep the user's choice; the store already persisted it locally.
      }
    },
  })
})
