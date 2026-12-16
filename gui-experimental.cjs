// FocusCode desktop GUI part. Prebuilt CommonJS: no JSX, no bundler required.
// The app provides @opencode/plugin/gui at runtime.
const { Plugin } = require("@opencode/plugin/gui")

const definition = Plugin.define({
  icons: {
    warpReset:
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M13.2 8a5.2 5.2 0 1 1-1.6-3.9"/><path d="M11.8 1.6v3h-3"/><circle cx="8" cy="8" r="0.7" fill="currentColor" stroke="none"/></svg>',
    warpAuto:
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M8.8 1.4 3.6 8.9h3.5l-.9 5.7 5.2-7.5H7.9l.9-5.7z"/></svg>',
  },
  i18n: {
    en: {
      "warpkit.warp": "WARP reset",
      "warpkit.warp.tooltip": "Close OpenCode, run WARP reset, then reopen OpenCode",
      "warpkit.autoreset": "WARP auto-reset",
      "warpkit.autoreset.tooltip": "Toggle: run the WARP reset automatically when the free-usage limit hits",
    },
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
    ctx.add(TitlebarItem, () => ({
      id: "warp-autoreset",
      label: ctx.t("warpkit.autoreset"),
      title: ctx.t("warpkit.autoreset.tooltip"),
      icon: ctx.icons.warpAuto,
      run: () => void run(
        ctx.sessions && ctx.sessions.current ? (ctx.sessions.current() || {}).id : undefined,
        "warpkit-autoreset",
        "toggle",
      ),
    }))
  },

  main(ctx) {
    ctx.log.write("info", "WARP Kit GUI loaded")
  },
})

module.exports = definition
module.exports.default = definition
