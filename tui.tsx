import { Plugin } from "@opencode/plugin/tui"

export default Plugin.define({
  id: "focuscode.warp",
  setup(context) {
    const run = async (name: "focuscode-warp-restart" | "focuscode-warp-dry") => {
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
          id: "focuscode.warp.apply",
          title: "WARP Reset: close, reset, reopen",
          bind: "ctrl+w",
          palette: true,
          async run() {
            const confirmed = await context.ui.dialog.confirm({
              title: "WARP Reset",
              message: "Close OpenCode, run WARP reset, then reopen OpenCode?",
              label: { confirm: "Run", cancel: "Cancel" },
            })
            if (confirmed) await run("focuscode-warp-restart")
          },
        },
        {
          id: "focuscode.warp.dry",
          title: "WARP Reset: dry run",
          palette: true,
          run: () => run("focuscode-warp-dry"),
        },
      ],
    }))

    context.ui.slot({
      append: "home.footer.status",
      render: () => (
        <text
          style={{ fg: context.theme.text.base, underline: true }}
          onMouseDown={() => context.keymap.dispatch("focuscode.warp.apply")}
        >
          {" ⟳ "}
        </text>
      ),
    })
  },
})
