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
  let serverOn = false
  let toggleInFlight = false
  // Bumped on every user toggle so a slow startup sync can't overwrite it.
  let choiceEpoch = 0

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

  // Pull the real server flag once so ON/OFF starts correct. Retries once on
  // failure; returns true only when server state was actually read.
  const sync = async () => {
    const epoch = choiceEpoch
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const result = await Server.RpcAsync("warp-kit.warp", "getAutoReset", {})
        const output = payload(result)
        if (output && typeof output.enabled === "boolean") {
          if (epoch === choiceEpoch) {
            serverOn = output.enabled
            setBoth(output.enabled)
          }
          return true
        }
        return false
      } catch (_) {
        if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 1200))
      }
    }
    return false
  }
  void sync()

  // Run the WARP reset. Primary path is the same one the composer uses for
  // /warpkit-warp-restart: POST /api/session/<id>/command (the app's own goal
  // plugin does exactly this). Server slash commands are NOT in the command
  // registry, so Commands.Run cannot reach them. Our RPC is the fallback.
  const runReset = async () => {
    let primaryErr = null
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
    } catch (err) {
      primaryErr = err
    }
    try {
      await Server.RpcAsync("warp-kit.warp", "runReset", {})
    } catch (err) {
      console.error("warpkit: reset failed", { primaryErr, rpcErr: err })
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
      if (toggleInFlight) return
      toggleInFlight = true
      choiceEpoch++
      const next = !autoOn
      setBoth(next)
      try {
        const result = await Server.RpcAsync("warp-kit.warp", "setAutoReset", { enabled: next })
        const output = payload(result)
        if (output && typeof output.enabled === "boolean") {
          serverOn = output.enabled
          setBoth(output.enabled)
        } else {
          serverOn = next
        }
      } catch (_) {
        // Reconcile with the server; if that fails too, revert to last known state.
        const ok = await sync()
        if (!ok) setBoth(serverOn)
      } finally {
        toggleInFlight = false
      }
    },
  })
})
