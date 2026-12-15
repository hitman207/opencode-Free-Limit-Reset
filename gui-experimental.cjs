// FocusCode desktop GUI part. Prebuilt CommonJS: no JSX, no bundler required.
// The app provides @opencode/plugin/gui at runtime.
const { Plugin } = require("@opencode/plugin/gui")

const definition = Plugin.define({
  i18n: {
    en: {
      "warpkit.warp": "WARP reset",
      "warpkit.warp.tooltip": "Close OpenCode, run WARP reset, then reopen OpenCode",
    },
  },

  setup(ctx) {
    const run = async (sessionID) => {
      if (!sessionID) return
      const session = ctx.sessions && ctx.sessions.get ? ctx.sessions.get(sessionID) : null
      const client = session && session.server && session.server.client ? session.server.client : ctx.client
      // The server command performs the exact sequence:
      // 1. close OpenCode  2. elevated WARP reset  3. reopen OpenCode
      await client.session.command({ sessionID, name: "warpkit-warp-restart", text: "" })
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
      icon: "terminal",
      run: () => void run(ctx.sessions && ctx.sessions.current ? (ctx.sessions.current() || {}).id : undefined),
    }))
  },

  main(ctx) {
    ctx.log.write("info", "WARP Kit GUI loaded")
  },
})

module.exports = definition
module.exports.default = definition
