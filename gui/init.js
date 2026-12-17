const plugin = require("@opencode/plugin")

module.exports = plugin.defineWindow((ctx) => {
  const Store = ctx.GetService("Store")
  const I18n = ctx.GetService("I18n")
  const Server = ctx.GetService("Server")
  const Sessions = ctx.GetService("Sessions")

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

  // RpcAsync returns ServerResponse: json is the FULL HTTP body, so the
  // method's value lives under output (or data.output for some endpoints).
  const payload = (result) => {
    if (!result || !result.json || typeof result.json !== "object") return null
    const json = result.json
    if (json.output !== undefined) return json.output
    if (json.data && typeof json.data === "object" && json.data.output !== undefined) return json.data.output
    return json
  }

  // Pull the real server flag once so ON/OFF starts correct.
  const sync = async () => {
    try {
      const result = await Server.RpcAsync("focuscode.warp", "getAutoReset", {})
      const output = payload(result)
      if (output && typeof output.enabled === "boolean") {
        setBoth(output.enabled)
      }
    } catch (_) {}
  }
  void sync()

  // Run the WARP reset. Primary path is the same one the composer uses for
  // /warpkit-warp-restart: POST /api/session/<id>/command (the app's own goal
  // plugin does exactly this). Server slash commands are NOT in the command
  // registry, so Commands.Run cannot reach them. Our RPC is the fallback.
  const runReset = async () => {
    try {
      const session = Sessions && typeof Sessions.Routed === "function"
        ? (Sessions.Routed() || (typeof Sessions.Open === "function" ? (Sessions.Open() || [])[0] : null))
        : null
      if (session && session.id && Server && typeof Server.RequestAsync === "function") {
        const res = await Server.RequestAsync(
          "POST",
          `/api/session/${Server.EncodeUri(session.id)}/command`,
          { name: "warpkit-warp-restart", text: "" },
        )
        if (res && res.ok) return
      }
    } catch (_) {}
    try {
      await Server.RpcAsync("focuscode.warp", "runReset", {})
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
        const output = payload(result)
        if (output && typeof output.enabled === "boolean") {
          setBoth(output.enabled)
        }
      } catch (_) {
        // Keep the user's choice; the store already persisted it locally.
      }
    },
  })
})
