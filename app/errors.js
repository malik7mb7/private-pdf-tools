/** An error the user can act on. `code` selects the message in i18n.js. */
export class ToolError extends Error {
  constructor(code, params = {}) {
    super(code);
    this.name = "ToolError";
    this.code = code;
    this.params = params;
  }
}
