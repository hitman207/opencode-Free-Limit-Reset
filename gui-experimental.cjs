// FocusCode desktop GUI part. Prebuilt CommonJS: no JSX, no bundler required.
// The app provides @opencode/plugin/gui at runtime.
const { Plugin, Store } = require("@opencode/plugin/gui")
const { Schema } = require("effect")
const { Rpc } = require("@opencode/plugin/rpc")

// Same contract as rpc.cjs (keep in sync): the GUI bundle cannot require
// sibling files, only the modules the app shares, so it is redefined here.
const WarpControl = Rpc.define({
  id: "focuscode.warp",
  methods: {
    getAutoReset: {
      input: { type: "object", additionalProperties: false },
      output: {
        type: "object",
        properties: { enabled: { type: "boolean" } },
        required: ["enabled"],
        additionalProperties: false,
      },
    },
    setAutoReset: {
      input: {
        type: "object",
        properties: { enabled: { type: "boolean" } },
        required: ["enabled"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: { enabled: { type: "boolean" } },
        required: ["enabled"],
        additionalProperties: false,
      },
    },
  },
  events: {},
})

const definition = Plugin.define({
  icons: {
    warpReset:
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M13.2 8a5.2 5.2 0 1 1-1.6-3.9"/><path d="M11.8 1.6v3h-3"/><circle cx="8" cy="8" r="0.7" fill="currentColor" stroke="none"/></svg>',
    warpAutoOn:
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path d="M8.8 1.4 3.6 8.9h3.5l-.9 5.7 5.2-7.5H7.9l.9-5.7z" fill="currentColor"/></svg>',
    warpAutoOff:
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M8.8 1.4 3.6 8.9h3.5l-.9 5.7 5.2-7.5H7.9l.9-5.7z"/><path d="M2.5 13.5 13.5 2.5"/></svg>',
  },
  i18n: {
    en: {
      "warpkit.warp": "WARP reset",
      "warpkit.warp.tooltip": "Close OpenCode, run WARP reset, then reopen OpenCode",
      "warpkit.autoreset.on": "WARP auto-reset: ON",
      "warpkit.autoreset.off": "WARP auto-reset: OFF",
      "warpkit.autoreset.tooltip": "When ON, the WARP reset runs automatically as soon as the free-usage limit hits",
    },
  },
  // Mirrors the server's state.json flag for display; the server stays the
  // source of truth and the button reconciles with it on every click.
  stores: {
    autoReset: Store.global(Schema.Struct({ enabled: Schema.Boolean }), { enabled: false }),
  },

  setup(ctx) {
    const run = async (sessionID, name = "warpkit-warp-restart", text = "") => {
      if (!sessionID) return
      const session = ctx.sessions && ctx.sessions.get ? ctx.sessions.get(sessionID) : null
      const client = session && session.server && session.server.client ? session.server.client : ctx.client
      // The server command performs the exact sequence:
      // 1. close OpenCode  2. elevated WARP reset  3. reopen OpenCode
      await client.session.command({ sessionID, name, text })
    }

    const { Command, TitlebarItem } = require("@opencode/plugin/gui")

    // Pull the real flag once when the window boots.
    const sync = async () => {
      try {
        const result = await ctx.client.rpc(WarpControl).getAutoReset({})
        ctx.stores.autoReset.set({ enabled: Boolean(result && result.enabled) })
      } catch (_) {}
    }
    void sync()

    const toggle = async () => {
      const next = !ctx.stores.autoReset.value.enabled
      ctx.stores.autoReset.set({ enabled: next })
      try {
        const result = await ctx.client.rpc(WarpControl).setAutoReset({ enabled: next })
        ctx.stores.autoReset.set({ enabled: Boolean(result && result.enabled) })
      } catch (_) {
        ctx.stores.autoReset.set({ enabled: !next })
      }
    }

    ctx.add(Command, () => ({
      id: "warp-reset",
      title: ctx.t("warpkit.warp"),
      description: ctx.t("warpkit.warp.tooltip"),
      bind: "ctrl+w",
      run: () => void run(ctx.sessions && ctx.sessions.current ? (ctx.sessions.current() || {}).id : undefined),
    }))

    // Small icon in the titlebar (top-right), far from the chat composer so it
    // is never clicked by accident while typing.
    ctx.add(TitlebarItem, () => ({
      id: "warp-reset",
      label: ctx.t("warpkit.warp"),
      title: ctx.t("warpkit.warp.tooltip"),
      icon: ctx.icons.warpReset,
      run: () => void run(ctx.sessions && ctx.sessions.current ? (ctx.sessions.current() || {}).id : undefined),
    }))

    // Toggle: auto-run the WARP reset whenever the free-usage limit hits.
    // Pressed style + filled/slashed bolt + ON/OFF hover label make the state
    // readable at a glance.
    ctx.add(TitlebarItem, () => ({
      id: "warp-autoreset",
      label: ctx.stores.autoReset.value.enabled ? ctx.t("warpkit.autoreset.on") : ctx.t("warpkit.autoreset.off"),
      title: ctx.t("warpkit.autoreset.tooltip"),
      icon: ctx.stores.autoReset.value.enabled ? ctx.icons.warpAutoOn : ctx.icons.warpAutoOff,
      pressed: ctx.stores.autoReset.value.enabled,
      run: () => void toggle(),
    }))
  },

  main(ctx) {
    ctx.log.write("info", "WARP Kit GUI loaded")
  },
})

module.exports = definition
module.exports.default = definition
