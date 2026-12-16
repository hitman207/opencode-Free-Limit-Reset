import { Plugin } from "@opencode/plugin/tui"

export default Plugin.define({
  id: "warpkit.warp",
  setup(context) {
    const run = async (name: "warpkit-warp-restart" | "warpkit-warp-dry" | "warpkit-autoreset") => {
      const route = context.ui.router.current()
      if (route?.type !== "session" || !route.sessionID) {
        context.ui.toast.show({
          message: "Open a session to use WARP Reset",
          variant: "warning",
        })
        return
      }
      await context.client.session.command({ sessionID: route.sessionID, name, text: "" })
    }

    context.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: "warpkit.warp.apply",
          title: "WARP Reset: close, reset, reopen",
          bind: "ctrl+w",
          palette: true,
          async run() {
            const confirmed = await context.ui.dialog.confirm({
              title: "WARP Reset",
              message: "Close OpenCode, run WARP reset, then reopen OpenCode?",
              label: { confirm: "Run", cancel: "Cancel" },
            })
            if (confirmed) await run("warpkit-warp-restart")
          },
        },
        {
          id: "warpkit.warp.dry",
          title: "WARP Reset: dry run",
          palette: true,
          run: () => run("warpkit-warp-dry"),
        },
        {
          id: "warpkit.warp.autoreset",
          title: "WARP auto-reset on limit: toggle",
          palette: true,
          run: () => run("warpkit-autoreset"),
        },
      ],
    }))

    context.ui.slot({
      append: "home.footer.status",
      render: () => (
        <text
          style={{ fg: context.theme.text.base, underline: true }}
          onMouseDown={() => context.keymap.dispatch("warpkit.warp.apply")}
        >
          {" ⟳ "}
        </text>
      ),
    })
  },
})
