// FocusCode desktop GUI part. Prebuilt CommonJS: no JSX, no bundler required.
// The app provides @opencode/plugin/gui at runtime.
const { Plugin } = require("@opencode/plugin/gui")

const definition = Plugin.define({
  i18n: {
    en: {
      "focuscode.warp": "WARP reset",
      "focuscode.warp.tooltip": "Close OpenCode, run WARP reset, then reopen OpenCode",
    },
  },

  setup(ctx) {
    const run = async (sessionID) => {
      if (!sessionID) return
      const session = ctx.sessions && ctx.sessions.get ? ctx.sessions.get(sessionID) : null
      const client = session && session.server && session.server.client ? session.server.client : ctx.client
      // The server command performs the exact sequence:
      // 1. close OpenCode  2. elevated WARP reset  3. reopen OpenCode
      await client.session.command({ sessionID, name: "focuscode-warp-restart", text: "" })
    }

    const { Command, ComposerPill } = require("@opencode/plugin/gui")

    ctx.add(Command, () => ({
      id: "warp-reset",
      title: ctx.t("focuscode.warp"),
      description: ctx.t("focuscode.warp.tooltip"),
      bind: "ctrl+w",
      run: () => void run(ctx.sessions && ctx.sessions.current ? (ctx.sessions.current() || {}).id : undefined),
    }))

    // Small icon button in the composer/chat bar.
    ctx.add(ComposerPill, {
      id: "warp-reset",
      order: 20,
      show: (input) => ({
        icon: "terminal",
        label: "",
        title: ctx.t("focuscode.warp.tooltip"),
        run: () => void run(input.session.id),
      }),
    })
  },

  main(ctx) {
    ctx.log.write("info", "focuscode GUI loaded")
  },
})

module.exports = definition
module.exports.default = definition
