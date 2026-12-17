// Shared RPC contract between the server part (index.mjs) and the GUI part
// (gui-experimental.cjs). CommonJS on purpose: the GUI part is a raw .cjs file
// loaded without a bundler, so it can only require() this file.
const { Rpc } = require("@opencode/plugin/rpc")

const AutoResetState = {
  type: "object",
  properties: { enabled: { type: "boolean" } },
  required: ["enabled"],
  additionalProperties: false,
}

const WarpControl = Rpc.define({
  id: "focuscode.warp",
  methods: {
    getAutoReset: {
      input: { type: "object", additionalProperties: false },
      output: AutoResetState,
    },
    setAutoReset: {
      input: {
        type: "object",
        properties: { enabled: { type: "boolean" } },
        required: ["enabled"],
        additionalProperties: false,
      },
      output: AutoResetState,
    },
    runReset: {
      input: { type: "object", additionalProperties: false },
      output: {
        type: "object",
        properties: { started: { type: "boolean" } },
        required: ["started"],
        additionalProperties: false,
      },
    },
  },
  events: {},
})

module.exports = { WarpControl }
